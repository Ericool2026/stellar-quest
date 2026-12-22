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
  const network=window.StellarTransfer;
  const retry=document.querySelector('#resume');
  let stream;
  let panel;
  let selection=0;
  const mb=n=>(n/1000000).toFixed(1);
  const stages={pilots:'正在准备飞行员',hangar:'正在准备机库',orbit:'正在准备星球',
    gallery:'正在载入相册',arcade:'正在准备游乐场'};
  function redraw({received,total,age,retry:reconnecting,paused,offline}){
    const block=panel?.root.hidden===false?panel:null;
    if(!block&&!message.isConnected)return;
    const label=block?.label||message;
    const progress=block?.bar||bar;
    const button=block?.retry||retry;
    const ratio=total?Math.min(1,received/total):0;
    progress.hidden=false;
    progress.value=ratio;
    button.hidden=!paused;
    button.disabled=offline;
    let line;
    const amount=received<100000?Math.ceil(received/1000)+' KB':mb(received)+' MB';
    if(offline)line='网络已断开，联网后将自动继续';
    else if(paused)line='下载中断，已收到 '+amount+'。可继续加载';
    else if(received===total)line='正在解密并准备画面…';
    else if(reconnecting)line='正在重连，已收到 '+amount+' / '+mb(total)+' MB';
    else if(age>=4)line='等待网络响应 '+age+' 秒 · 已收到 '+amount;
    else if(!received)line='正在连接下载服务器…';
    else line=(block?.title||'载入首页')+' '+Math.max(1,Math.floor(100*ratio))+'% · '+amount+' / '+mb(total)+' MB';
    if(label.textContent!==line)label.textContent=line;
  }
  retry.addEventListener('click',()=>stream?.resume());
  function connectGame(){
    const root=document.createElement('aside');
    root.id='sqLoadPanel';
    root.hidden=true;
    root.innerHTML='<div><span role="status"></span><progress max="1" aria-label="资源加载进度"></progress><button type="button" hidden>继续加载</button></div>';
    document.body.append(root);
    panel={root,label:root.querySelector('span'),bar:root.querySelector('progress'),retry:root.querySelector('button')};
    panel.retry.addEventListener('click',()=>stream.resume());
    function watch(names){
      const id=++selection;
      panel.title=stages[names.at(-1)]||'正在加载';
      root.hidden=false;
      stream.observe(names);
      return id;
    }
    function close(){
      root.hidden=true;
      stream.observe([]);
    }
    function fail(){
      stream.observe([]);
      panel.label.textContent='游戏资源打开失败，请刷新后再试。';
      panel.bar.hidden=true;
      panel.retry.hidden=false;
      panel.retry.textContent='重新载入';
      panel.retry.onclick=()=>location.reload();
    }
    window.STELLAR_STREAM={
      need(name){
        if(name==='hangar')return Promise.all([stream.need('crew'),stream.need(name)]);
        return stream.need(name);
      },
      async media(path){
        await stream.need(path.slice('assets/'.length),true);
        return stream.assets[path];
      },
      watch(name){watch([name])},
      prepared(){if(panel.title===stages.pilots)close()},
      defer(names,done){
        if(names.includes('arcade')||names.includes('hangar'))names=['crew',...names];
        if(!stream.ready('pilots'))names=['pilots',...names];
        if(names.every(stream.ready))return false;
        const work=names.map(n=>stream.need(n));
        const id=watch(names);
        Promise.all(work).then(()=>{
          if(selection!==id)return;
          close();
          done();
        },fail);
        return true;
      }
    };
    const style=document.createElement('style');
    style.textContent='#sqLoadPanel[hidden]{display:none}#sqLoadPanel{position:fixed;inset:0;display:grid;place-items:center;z-index:2147483000;background:#030c21a3;touch-action:none;color:#e8fbff}#sqLoadPanel>div{width:min(88vw,395px);background:#0c2046;border:1px solid #416493;border-radius:20px;box-shadow:0 10px 40px #02071784;padding:26px 20px;text-align:center;font:600 15px/1.6 system-ui,sans-serif}#sqLoadPanel progress{display:block;accent-color:#6ceaff;width:100%;height:10px;margin:16px auto 0}#sqLoadPanel button:not([hidden]){display:block;margin:22px auto 0;padding:12px 26px;border-radius:14px;background:#ffca59;color:#302112;cursor:pointer}#sqLoadPanel [hidden]{display:none!important}';
    document.head.append(style);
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
    connectGame();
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
    let code = input.value.normalize('NFKC').trim().toUpperCase().replace(/[\s\u200B-\u200D\uFEFF\u2010-\u2015\u2212-]/g,'');
    if (!/^[A-HJ-NP-Z2-9]{20}$/.test(code)) return rejectCode();
    input.removeAttribute('aria-invalid');
    busy(true);
    message.textContent = '正在验证试玩码…';
    try {
      const bytes = await network.header(version, () => {
        message.textContent='正在重连验证服务…';
      });
      const key = await derive(code, bytes.subarray(0,16));
      code = '';
      let plain;
      try {
        plain = await network.open(key, 'entry-' + version, bytes.subarray(16));
      } catch {
        return rejectCode();
      }
      input.value = '';
      const index = JSON.parse(decode.decode(plain));
      if (index.version !== version) throw new Error('Unexpected version');
      stream=network.openStream(index,key,redraw);
      const initial=Promise.all([stream.need('code'),stream.need('home')]);
      stream.observe(['code','home']);
      await initial;
      stream.observe([]);
      launch(index,stream.entry());
    } catch {
      stream?.observe([]);
      retry.hidden=true;
      busy(false);
      message.textContent = input.value ? '暂时无法连接，请检查网络后再点开始试玩。':'游戏文件未能打开，请刷新页面重试。';
    }
  });
})();
