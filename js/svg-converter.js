(() => {
  const form = document.querySelector('#svg-converter');
  const fileInput = document.querySelector('#svg-file');
  const sourceInput = document.querySelector('#svg-source');
  const formatInput = document.querySelector('#svg-format');
  const status = document.querySelector('#svg-status');
  const submitButton = form.querySelector('button');
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const pixelsPerUnit = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };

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

  function getOutputSize(root, image) {
    const [,, viewWidth, viewHeight] = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    let width = toPixels(root.style?.width || root.getAttribute('width') || '');
    let height = toPixels(root.style?.height || root.getAttribute('height') || '');
    if (viewWidth > 0 && viewHeight > 0) {
      const ratio = viewWidth / viewHeight;
      width ||= height ? height * ratio : viewWidth;
      height ||= width / ratio;
    }

    width = Math.max(1, Math.round(width || image.naturalWidth || 300));
    height = Math.max(1, Math.round(height || image.naturalHeight || 150));
    if (width > 8192 || height > 8192 || width * height > 16777216) {
      throw new Error('图片尺寸过大，请缩小 SVG 的宽高后重试。');
    }
    return { width, height };
  }

  async function convert(source, mimeType) {
    const { root, markup } = readSvg(source);
    const svgUrl = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      // Load as an image so embedded scripts cannot run in the page.
      const image = new Image();
      image.src = svgUrl;
      await image.decode();

      const { width, height } = getOutputSize(root, image);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('浏览器无法创建画布，请重试。');

      if (mimeType === 'image/jpeg') {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image, 0, 0, width, height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mimeType, 0.92));
      if (!blob || blob.type !== mimeType) throw new Error('浏览器无法导出所选格式，请重试。');
      return { blob, width, height };
    } finally {
      URL.revokeObjectURL(svgUrl);
    }
  }

  fileInput.addEventListener('change', async () => {
    const [file] = fileInput.files;
    if (!file) return;
    sourceInput.value = '';
    status.textContent = '正在读取文件…';
    try {
      const source = await file.text();
      if (fileInput.files[0] !== file) return;
      sourceInput.value = source;
      status.textContent = source.trim() ? '' : '文件为空，请重新选择。';
    } catch {
      if (fileInput.files[0] !== file) return;
      fileInput.value = '';
      status.textContent = '无法读取文件，请重新选择。';
    }
  });

  sourceInput.addEventListener('input', () => {
    fileInput.value = '';
    status.textContent = '';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const source = sourceInput.value.trim();
    if (!source) {
      status.textContent = '请粘贴 SVG 源码、SVG 链接或选择文件。';
      return;
    }

    const format = formatInput.value;
    const basename = fileInput.files[0]?.name.replace(/\.svg$/i, '') || 'image';
    submitButton.disabled = true;
    status.textContent = '正在转换…';
    try {
      const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png';
      const { blob, width, height } = await convert(source, mimeType);
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = `${basename}.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 30000);
      status.textContent = `已生成 ${width} × ${height} 像素的 ${format.toUpperCase()} 图片。`;
    } catch (error) {
      status.textContent = error instanceof Error && !(error instanceof DOMException)
        ? error.message
        : '无法渲染 SVG，请检查源码后重试。';
    } finally {
      submitButton.disabled = false;
    }
  });

  form.hidden = false;
})();
