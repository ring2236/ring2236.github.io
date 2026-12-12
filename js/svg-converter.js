(() => {
  const converter = document.querySelector('#svg-converter');
  const fileInput = document.querySelector('#svg-file');
  const sourceInput = document.querySelector('#svg-source');
  const formatInput = document.querySelector('#svg-format');
  const resolutionInput = document.querySelector('#svg-resolution');
  const status = document.querySelector('#svg-status');
  const previewPanel = document.querySelector('#svg-preview');
  const previewImage = document.querySelector('#svg-preview-image');
  const copyButton = document.querySelector('#svg-copy');
  const downloadLink = document.querySelector('#svg-download');
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const pixelsPerUnit = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };
  const canvasLimits = [
    { edge: 8192, pixels: 32 * 1024 * 1024 },
    { edge: 4096, pixels: 16 * 1024 * 1024 },
  ];
  let preview;
  let revision = 0;
  let previewTimer;
  let renderQueue = Promise.resolve();

  function decodeSvgSource(source) {
    const quoted = /^(["'])([\s\S]*)\1$/.exec(source);
    const input = quoted ? quoted[2].trim() : source;
    const isDataUrl = /^data:/i.test(input);
    if (!isDataUrl && !/^%3c/i.test(input)) return input;

    const match = /^data:image\/svg\+xml((?:;[^,]*)?),([\s\S]*)$/i.exec(input);
    if (isDataUrl && !match) throw new Error('请粘贴完整的 data:image/svg+xml 链接。');

    try {
      const decoded = decodeURIComponent(match ? match[2] : input);
      if (!match || !/;base64$/i.test(match[1])) return decoded;

      const bytes = Uint8Array.from(atob(decoded), character => character.charCodeAt(0));
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('无法解码 SVG，请检查是否完整复制。');
    }
  }

  function readSvg(source) {
    const doc = new DOMParser().parseFromString(decodeSvgSource(source), 'image/svg+xml');
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || root.localName !== 'svg' ||
        (root.namespaceURI && root.namespaceURI !== svgNamespace)) {
      throw new Error('SVG 格式无效，请粘贴完整的源码或链接，或重新选择文件。');
    }

    const markup = new XMLSerializer().serializeToString(root);
    return {
      root,
      markup: root.namespaceURI ? markup : markup.replace(/^<svg(?=[\s/>])/, `<svg xmlns="${svgNamespace}"`),
    };
  }

  function toPixels(length) {
    const match = /^(\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc)?$/i.exec(length.trim());
    return match ? Number(match[1]) * pixelsPerUnit[(match[2] || 'px').toLowerCase()] : 0;
  }

  function getSourceSize(root, image) {
    const [,, viewWidth, viewHeight] = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    let width = toPixels(root.style?.width || root.getAttribute('width') || '');
    let height = toPixels(root.style?.height || root.getAttribute('height') || '');
    if (viewWidth > 0 && viewHeight > 0) {
      const ratio = viewWidth / viewHeight;
      width ||= height ? height * ratio : viewWidth;
      height ||= width / ratio;
    }

    width ||= image.naturalWidth || 300;
    height ||= image.naturalHeight || 150;
    if (!(width * height > 0) || !Number.isFinite(width * height)) {
      throw new Error('SVG 的宽高无效，请检查源码。');
    }
    return { width, height };
  }

  function getOutputSize({ width, height }, requestedScale, limit) {
    const maxScale = Math.min(limit.edge / Math.max(width, height), Math.sqrt(limit.pixels / (width * height)));
    const scale = Math.min(requestedScale, maxScale);
    const round = requestedScale < maxScale ? Math.round : Math.floor;
    return {
      width: Math.max(1, round(width * scale)),
      height: Math.max(1, round(height * scale)),
    };
  }

  async function renderImage(image, mimeType, { width, height }) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const context = canvas.getContext('2d');
      if (!context) return null;

      if (mimeType === 'image/jpeg') {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image, 0, 0, width, height);
      return await new Promise(resolve => canvas.toBlob(resolve, mimeType, 0.98));
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async function convert(source, mimeType, requestedScale) {
    const { root, markup } = readSvg(source);
    const svgUrl = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      // Load as an image so embedded scripts cannot run in the page.
      const image = new Image();
      image.src = svgUrl;
      await image.decode();

      const sourceSize = getSourceSize(root, image);
      let previousSize;
      for (const limit of canvasLimits) {
        const size = getOutputSize(sourceSize, requestedScale, limit);
        if (size.width === previousSize?.width && size.height === previousSize?.height) break;
        const blob = await renderImage(image, mimeType, size);
        if (blob?.type === mimeType) return { blob, ...size };
        previousSize = size;
      }
      throw new Error('当前浏览器无法导出所选图片，请尝试较低分辨率。');
    } finally {
      URL.revokeObjectURL(svgUrl);
    }
  }

  function resetPreview() {
    revision++;
    clearTimeout(previewTimer);
    status.textContent = '';
    if (!preview) return;

    previewPanel.hidden = true;
    previewImage.removeAttribute('src');
    downloadLink.removeAttribute('href');
    URL.revokeObjectURL(preview.url);
    preview = undefined;
  }

  function schedulePreview() {
    resetPreview();
    const source = sourceInput.value.trim();
    if (!source) return;

    const currentRevision = revision;
    status.textContent = '正在生成预览…';
    previewTimer = setTimeout(() => {
      // Avoid allocating multiple high-resolution canvases during rapid edits.
      renderQueue = renderQueue.then(() => {
        if (currentRevision === revision) return updatePreview(source, currentRevision);
      });
    }, 150);
  }

  async function updatePreview(source, currentRevision) {
    const format = formatInput.value;
    const basename = fileInput.files[0]?.name.replace(/\.svg$/i, '') || 'image';
    try {
      const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png';
      const { blob, width, height } = await convert(source, mimeType, Number(resolutionInput.value));
      if (currentRevision !== revision) return;

      preview = { blob, width, height, url: URL.createObjectURL(blob) };
      previewImage.src = preview.url;
      downloadLink.href = preview.url;
      downloadLink.download = `${basename}.${format}`;
      previewPanel.hidden = false;
      status.textContent = `已生成 ${width} × ${height} 像素的 ${format.toUpperCase()} 图片。`;
    } catch (error) {
      if (currentRevision !== revision) return;
      status.textContent = error instanceof Error && !(error instanceof DOMException)
        ? error.message
        : '无法渲染 SVG，请检查源码后重试。';
    }
  }

  async function pngForClipboard({ blob, width, height }) {
    const image = await createImageBitmap(blob);
    try {
      const png = await renderImage(image, 'image/png', { width, height });
      if (!png) throw new Error('Unable to encode clipboard image');
      return png;
    } finally {
      image.close();
    }
  }

  copyButton.addEventListener('click', async () => {
    const current = preview;
    if (!current) return;

    copyButton.disabled = true;
    try {
      if (!navigator.clipboard?.write || !window.ClipboardItem) {
        throw new Error('Image clipboard unavailable');
      }
      const png = current.blob.type === 'image/png' ? current.blob : pngForClipboard(current);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      if (preview === current) status.textContent = '图片已复制，可以直接粘贴。';
    } catch {
      if (preview === current) status.textContent = '未能自动复制，可右键或长按预览图，选择「复制图片」。';
    } finally {
      copyButton.disabled = false;
    }
  });

  fileInput.addEventListener('change', async () => {
    const [file] = fileInput.files;
    if (!file) return;
    resetPreview();
    sourceInput.value = '';
    status.textContent = '正在读取文件…';
    try {
      const source = await file.text();
      if (fileInput.files[0] !== file) return;
      sourceInput.value = source;
      schedulePreview();
      if (!source.trim()) status.textContent = '文件为空，请重新选择。';
    } catch {
      if (fileInput.files[0] !== file) return;
      fileInput.value = '';
      status.textContent = '无法读取文件，请重新选择。';
    }
  });

  sourceInput.addEventListener('input', () => {
    fileInput.value = '';
    schedulePreview();
  });
  formatInput.addEventListener('change', schedulePreview);
  resolutionInput.addEventListener('change', schedulePreview);

  converter.hidden = false;
  schedulePreview();
})();
