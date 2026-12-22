(() => {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const form = document.querySelector('form');
  const input = document.querySelector('#code');
  const reveal = document.querySelector('#reveal');
  const message = document.querySelector('#message');
  const bar = document.querySelector('progress');
  const start = document.querySelector('#start');
  const encode = new TextEncoder();
  const decode = new TextDecoder();
  const getURL = path => new URL(path, base);
  const toggle = show => {
    input.type = show ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(show));
    reveal.setAttribute('aria-label', show ? '隐藏试玩码' : '显示试玩码');
  };
  reveal.addEventListener('click', () => toggle(input.type === 'password'));
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    message.textContent = '';
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });

  async function derive(text, salt) {
    const secret = await crypto.subtle.importKey('raw', encode.encode(text), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, secret,
      { name: 'AES-GCM', length: 256 }, false, ['decrypt']
    );
  }
  function decrypt(key, id, data) {
    return crypto.subtle.decrypt({
      name: 'AES-GCM', iv: data.subarray(0, 12),
      additionalData: encode.encode('stellar-quest/1/' + id), tagLength: 128
    }, key, data.subarray(12));
  }
  async function download(path, expectedSize) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50000);
      try {
        const res = await fetch(getURL(path), {
          credentials:'omit', referrerPolicy:'no-referrer', signal:controller.signal,
          cache: attempt ? 'reload' : 'default'
        });
        if (!res.ok) throw new Error('Load failed');
        const data = new Uint8Array(await res.arrayBuffer());
        if (expectedSize && data.length !== expectedSize) throw new Error('Incomplete download');
        return data;
      } catch (error) {
        if (attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }
  }
  async function unpack(index, key) {
    const assets = Object.create(null);
    const queue = index.parts.slice();
    const total = queue.reduce((size, part) => size + part.size, 0);
    let loaded = 0;
    let failed = false;
    let css;
    let script;
    bar.hidden = false;
    bar.value = 0;
    message.textContent = '正在载入游戏…';
    async function worker() {
      while (queue.length && !failed) {
        const part = queue.shift();
        const sealed = await download(part.path, part.size);
        const raw = await decrypt(key, part.id, sealed);
        let payload = new Uint8Array(raw);
        if (part.gzip) {
          const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
          payload = new Uint8Array(await new Response(stream).arrayBuffer());
        }
        if (failed) return;
        let offset = 0;
        for (const file of part.records) {
          const bytes = payload.subarray(offset, offset + file.size);
          offset += file.size;
          if (file.path === 'game.css') css = decode.decode(bytes);
          else if (file.path === 'game.js') script = new Blob([bytes], {type:file.type});
          else assets[file.path] = URL.createObjectURL(new Blob([bytes], {type:file.type}));
        }
        if (offset !== payload.length) throw new Error('Incomplete content');
        loaded += part.size;
        bar.value = loaded / total;
        message.textContent = '正在载入游戏  ' + Math.floor(bar.value * 100) + '%';
      }
    }
    try {
      await Promise.all(Array.from({length:5}, () => worker()));
      css = css.replace(/url\(\s*["']?(assets\/[^"')\s]+)["']?\s*\)/g, (_, path) => {
        if (!assets[path]) throw new Error('Missing asset');
        return 'url("' + assets[path] + '")';
      });
      return {assets, css, script};
    } catch (error) {
      failed = true;
      Object.values(assets).forEach(url => URL.revokeObjectURL(url));
      throw error;
    }
  }
  function launch(index, game) {
    window.STELLAR_SMOOTH = document.querySelector('#smooth')?.checked !== false;
    const target = getURL(index.version + '/');
    target.hash = location.hash;
    history.replaceState(null, '', target);
    document.title = index.title;
    document.querySelector('#gateStyles').remove();
    const styles = document.createElement('style');
    styles.textContent = game.css;
    document.head.append(styles);
    document.body.innerHTML = index.body;
    window.SHIP_ASSETS = game.assets;
    const script = document.createElement('script');
    script.src = URL.createObjectURL(game.script);
    script.onload = () => URL.revokeObjectURL(script.src);
    script.onerror = () => {
      document.body.textContent = '游戏启动失败，请刷新页面后重试。';
    };
    document.body.append(script);
  }
  function busy(value) {
    form.querySelector('fieldset').disabled = value;
    form.setAttribute('aria-busy', String(value));
    start.textContent = value ? '正在准备' : '开始试玩';
    bar.hidden = true;
    toggle(false);
  }
  function rejectCode() {
    busy(false);
    input.setAttribute('aria-invalid', 'true');
    message.textContent = '试玩码不正确，请检查后重试。';
    input.focus();
    input.select();
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (start.disabled || form.getAttribute('aria-busy') === 'true') return;
    if (!window.isSecureContext || !window.crypto?.subtle || !window.DecompressionStream) {
      message.textContent = '请用新版 Chrome、Safari 或 Edge 打开 HTTPS 链接。';
      return;
    }
    const version = form.elements.version.value;
    let code = input.value.trim().toUpperCase().replace(/[\s-]/g,'');
    if (!/^[A-HJ-NP-Z2-9]{20}$/.test(code)) return rejectCode();
    input.removeAttribute('aria-invalid');
    busy(true);
    message.textContent = '正在验证试玩码…';
    try {
      const bytes = await download(version + '/launch.bin?v=2');
      const key = await derive(code, bytes.subarray(0,16));
      code = '';
      let plain;
      try {
        plain = await decrypt(key, 'index-' + version, bytes.subarray(16));
      } catch {
        return rejectCode();
      }
      input.value = '';
      const index = JSON.parse(decode.decode(plain));
      if (index.version !== version) throw new Error('Unexpected version');
      const game = await unpack(index, key);
      launch(index, game);
    } catch {
      busy(false);
      message.textContent = '加载未完成，请检查网络后重新输入试玩码。';
    }
  });
})();
