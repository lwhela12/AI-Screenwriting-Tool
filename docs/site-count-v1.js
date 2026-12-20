/* Saved You a Seat Studios · anonymous totals and separately consented Google Analytics.
   This file is distributed unchanged from the Studio repository. */
(() => {
  'use strict';
  const name = document.currentScript?.getAttribute('data-syas-site');
  if (!name || window.top !== window.self || window.__syasCountInstalled ||
      navigator.globalPrivacyControl || navigator.doNotTrack === '1' ||
      !window.crypto?.randomUUID || !window.fetch || location.protocol !== 'https:') return;
  window.__syasCountInstalled = true;
  function optedOut() {
    if (navigator.globalPrivacyControl || navigator.doNotTrack==='1') return true;
    if (name!=='oracle-site') return false;
    try { return localStorage.getItem('oracle_analytics_opt_out')==='1'; }
    catch { return true; }
  }
  if (optedOut()) return;
  const endpoint = 'https://savedyouaseatstudios.com/api/site-count';
  const apps = {'wpc':'wpc-dashboard','hive':'hive-app','jjs':'jjs-app'};
  const rooms = ['sun','syas','tne','itp','pvine','lovers','burn','natwrites','ldl','social'];
  const labels = {
    '':'home',index:'home',artist:'about',about:'about',approach:'about',overview:'about',
    contact:'contact',work:'work',projects:'work',technology:'services',services:'services',
    meet:'book',book:'book',booking:'book',privacy:'privacy',shop:'shop',browse:'shop',store:'shop',
    books:'stories',stories:'stories',demos:'demo',workbench:'demo',office:'office',
    gallery:'gallery',custom:'custom',salon:'home',garden:'home',guide:'about','quick-start':'about',
  };
  const at = (host,domain) => host===domain || host.endsWith('.'+domain);
  function referrer() {
    if (!document.referrer) return 'direct';
    try {
      const h=new URL(document.referrer).hostname;
      if (h===location.hostname) return 'internal';
      if (at(h,'savedyouaseatstudios.com')) return 'studio';
      if (/(^|\.)google\.[a-z.]{2,7}$/.test(h)) return 'google';
      for (const brand of ['bing','instagram','facebook','linkedin','youtube','pinterest','tiktok']) {
        if (at(h,brand+'.com')) return brand;
      }
      return 'other';
    } catch { return 'direct'; }
  }
  const time=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'});
  // The independent Studio counter sends a day gap, never a browser identifier.
  function visitGap(site) {
    try {
      const parts=Object.fromEntries(time.formatToParts(new Date()).map(x=>[x.type,x.value]));
      const today=Date.UTC(+parts.year,+parts.month-1,+parts.day)/86400000;
      const key='syas.day.'+site;
      const previous=Number(localStorage.getItem(key));
      if (previous!==today) localStorage.setItem(key,String(today));
      return Number.isInteger(previous) && previous>0 && previous<=today ? Math.min(15,today-previous) : 15;
    } catch { return -1; }
  }
  let site, page, source, last='',lastPublic;
  // Basic consent mode. Google runs only in a disposable, clean local document,
  // after a choice for this origin and this verified web stream. The public
  // page passes fixed labels only, never its title, query, hash or form values.
  const websites = {
    'syas-main':['savedyouaseatstudios.com',''],
    'fpb-site':['finepointebeauty.com','','gallery','artist','services'],
    'infiniti-site':['infiniticrochets.com','','artist','browse','custom','contact'],
    'nellie-site':['usenellie.com',''],
    'charlee-site':['charleeshae.com',''],
    'oracle-site':['qoracle.app','','astrology'],
    'wishes-site':['wishes.savedyouaseatstudios.com',''],
    'pica-site':['writewithpica.com','','quick-start'],
    'wpc-site':['whelanpartnersconsulting.com','','office','meet','approach','work','contact','overview',
      'work/wound-care-experts','work/nevada-workers-comp','coming-soon'],
    'density-site':['poweredbydensity.ai','','technology','workbench','contact'],
    'nvwc-workbench':['nvwcworkbench.com',''],
    'hive-public':['the-hive.app',''],
    'jjs-site':['jasminesjamminsprouts.com','','one-pager'],
    'tne-site':['thenateffect.com','','ideas','gifts/phone-case','gifts/photo-puzzle','gifts/photo-keychain',
      'gifts/trucker-hat','gifts/vibe-coder','gifts/magnetic-case','gifts/desert-glow','gifts/cat-magnet',
      'gifts/rainbow-whales','gifts/artistic-kiss'],
    'chance-site':['chanceencountersbynat.com',''],
    'itp-site':['infinitextpublishing.com',''],
    'ldl-site':['lastdaylibations.com',''],
    'lovers-site':['lovers.thenateffect.com',''],
  };
  const asset = document.currentScript?.src;
  const siteDef = Object.hasOwn(websites,name) ? websites[name] : null;
  const key = 'syas.analytics.choice.1.' + name;
  const prefix = 'syas' + name.replace(/[^a-z0-9]/g,'');
  let measurement, surface, frame, tag, notice, modal, launch, status, expiryTimer;
  let generation = 0, lastGoogle = '';
  function publicPath() {
    if (!siteDef || location.protocol!=='https:' || location.port ||
        location.hostname.replace(/^www\./,'')!==siteDef[0] || optedOut() || window.self!==window.top) return null;
    const path=location.pathname.replace(/^\//,'').replace(/(?:^|\/)index\.html$/,'').replace(/\/$/,'').replace(/\.html$/,'');
    if (path!=='privacy' && !siteDef.slice(1).includes(path)) return null;
    // A public landing URL can also host an authenticated shopper or guest.
    if(path==='' && (name==='lovers-site' || name==='nellie-site') &&
       !document.querySelector('main[data-analytics-public]'))return null;
    if(name==='oracle-site' && location.hash && !/^#(?:read|learn(?:\/(?:tarot|runes|iching|number|how))?)$/.test(location.hash))return null;
    // Private links and preview state are deliberately outside the approved routes.
    if (/(?:[?&#])(access_token|refresh_token|code|token|key|preview|studio_preview|invite|email|auth|guest|reset|password|session|id|share|family|invitation|user|student)=/i.test(location.search+location.hash) ||
      /^#\/?(?:auth|admin|account|guest|invite|journal|private|member|portal|request-access|login|family)(?:[/?=&]|$)/i.test(location.hash))return null;
    return path;
  }
  function choice() {
    try {
      const saved=JSON.parse(localStorage.getItem(key) || 'null');
      if(saved && saved.stream===measurement && Number.isFinite(saved.until) && saved.until>Date.now() &&
         saved.until<=Date.now()+181*86400000 && ['allow','decline'].includes(saved.value))return saved;
    } catch { /* Private browsing can restrict storage. Keep collection off. */ }
    return null;
  }
  // On an earlier visit a live Google tag could start with its default cookie names.
  // Only retire that stream's cookies when this origin already has a matching choice.
  function retireDefaultCookies(){
    if(!measurement || !choice())return;
    try {
      const own='_ga_'+measurement.slice(2);
      const names=document.cookie.split(';').map(part=>part.trim().split('=')[0]);
      if(!names.includes(own))return;
      const remove=[own];
      if(!names.some(k=>k.startsWith('_ga_') && k!==own))remove.push('_ga');
      const domain=siteDef[0];
      const parent=domain==='wishes.savedyouaseatstudios.com'?'savedyouaseatstudios.com':
        domain==='lovers.thenateffect.com'?'thenateffect.com':domain;
      for(const name of remove){
        const expire=name+'=; Path=/; Max-Age=0; SameSite=Lax; Secure';
        document.cookie=expire;
        document.cookie=expire+'; Domain='+domain;
        if(domain!==parent)document.cookie=expire+'; Domain='+parent;
      }
    } catch { /* Cookies are already blocked. */ }
  }
  function stop(clearCookies=false) {
    if(expiryTimer)clearTimeout(expiryTimer);
    if (frame) {
      try { frame.contentWindow['ga-disable-'+measurement]=true; } catch { /* Already detached. */ }
      frame.remove();
    }
    frame=null;tag=null;lastGoogle='';
    if(clearCookies) {
      retireDefaultCookies();
      try {
        for(const part of document.cookie.split(';')){
          const k=part.trim().split('=')[0];
          if((k.startsWith(prefix+'_ga') || k.startsWith(prefix+'__ga')) && /^[a-zA-Z0-9_]+$/.test(k))
            document.cookie=k+'=; Path=/; Max-Age=0; SameSite=Lax; Secure';
        }
      }catch { /* Cookies are already blocked. */ }
    }
  }
  function allowed() {
    return Boolean(measurement && surface!=null && publicPath()===surface && choice()?.value==='allow');
  }
  const goals = {
    planner:'website_planner_click', interest:'website_interest_open', pica:'pica_site_click',
    buildlead:'generate_lead', quote:'generate_lead',
  };
  function sendGoogle(kind) {
    if(!allowed()) { if(frame)stop(); return; }
    if(!tag)return;
    const type=Object.hasOwn(goals,kind)?goals[kind]:
      kind==='view'?'page_view':kind==='inquiry'?'inquiry_submit':kind+'_click';
    if(kind==='view' && lastGoogle===surface+'|'+measurement)return;
    if(kind==='view')lastGoogle=surface+'|'+measurement;
    tag('event',type,{send_to:measurement,page_location:location.origin+'/'+surface,
      page_title:surface || 'Home',page_referrer:safeReferrer()});
  }
  const referrals={google:'google.com',bing:'bing.com',studio:'savedyouaseatstudios.com',instagram:'instagram.com',
    facebook:'facebook.com',linkedin:'linkedin.com',pinterest:'pinterest.com',youtube:'youtube.com',tiktok:'tiktok.com'};
  function safeReferrer(){
    return Object.hasOwn(referrals,source)?'https://'+referrals[source]+'/':'';
  }
  function begin(){
    if(!allowed() || frame || !asset)return;
    const local=new URL('site-measure.html',asset);
    if(local.origin!==location.origin)return;
    const pane=document.createElement('iframe');
    pane.hidden=true;pane.tabIndex=-1;pane.title='Optional website analytics';
    pane.setAttribute('aria-hidden','true');pane.referrerPolicy='no-referrer';
    pane.addEventListener('load',()=>{
      if(frame!==pane || !allowed())return;
      const doc=pane.contentDocument,win=pane.contentWindow;
      if(!doc?.querySelector('meta[name="studio-measurement"][content="1"]') || !win){stop();return;}
      win.dataLayer=[];
      tag=function(){win.dataLayer.push(arguments);};
      win.gtag=tag;
      const deny={analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'};
      tag('consent','default',deny);
      tag('consent','update',{...deny,analytics_storage:'granted'});
      tag('set','ads_data_redaction',true);
      // Live Google destinations can initialize before config is consumed.
      // Set the defaults in this isolated frame first, then configure the stream.
      const config={send_page_view:false,allow_google_signals:false,
        allow_ad_personalization_signals:false,allow_enhanced_conversions:false,
        cookie_domain:'none',cookie_prefix:prefix,cookie_expires:15552000,cookie_update:false,
        cookie_flags:'SameSite=Lax;Secure',page_location:location.origin+'/'+surface,
        page_title:surface || 'Home',page_referrer:safeReferrer()};
      for(const [field,value] of Object.entries(config))tag('set',field,value);
      tag('js',new Date());
      tag('config',measurement,config);
      sendGoogle('view');
      if(!allowed()){stop();return;}
      const js=doc.createElement('script');
      js.async=true;js.referrerPolicy='no-referrer';
      js.src='https://www.googletagmanager.com/gtag/js?id='+measurement;
      js.addEventListener('error',()=>{ if(frame===pane)stop(); },{once:true});
      doc.head.append(js);
    },{once:true});
    frame=pane;pane.src=local.href;document.body.append(pane);
    const expire=()=>{
      const c=choice();
      if(!allowed() || !c){stop(true);updateChoice();return;}
      expiryTimer=setTimeout(expire,Math.min(86400000,c.until-Date.now()+100));
    };
    expire();
  }
  function updateChoice(){
    if(!notice)return;
    const selected=choice()?.value;
    status.textContent=selected==='allow'?'Google Analytics is on for this website.':
      selected==='decline'?'Google Analytics is off for this website.':'Google Analytics is off until you allow it.';
    launch.setAttribute('aria-label','Analytics choices. '+status.textContent);
  }
  function choose(value){
    if(publicPath()===null){suspend();return;}
    if(value==='decline')stop(true);
    try {
      localStorage.setItem(key,JSON.stringify({stream:measurement,value,until:Date.now()+180*86400000}));
      if(choice()?.value!==value)throw Error('not saved');
    } catch {
      stop(true);
      try{localStorage.removeItem(key);}catch{ /* Storage blocked. */ }
      status.textContent='Your browser could not save this choice. Google Analytics is off on this page.';
      return;
    }
    updateChoice();
    if(value==='allow')begin();
    modal.close();
    launch.textContent=value==='allow'?'Analytics on':'Analytics off';
    setTimeout(()=>{if(launch)launch.textContent='Analytics';},3200);
  }
  function mount(){
    if(notice || !document.body || !window.HTMLDialogElement || !window.CSSStyleSheet)return;
    // React owns the slot but never reconciles its shadow tree.
    const place=document.querySelector('[data-analytics-slot]');
    notice=place || document.createElement('div');
    if(!place)notice.setAttribute('data-analytics-choice','');
    const shadow=notice.shadowRoot || notice.attachShadow({mode:'open'});
    const style=new CSSStyleSheet();
    style.replaceSync(
      ':host{all:initial;color-scheme:light;font:15px/1.5 system-ui,sans-serif}:host([data-analytics-inline]){display:inline-flex;justify-content:center;align-items:center;max-width:100%}'+
      '*{box-sizing:border-box} button{min-height:44px;border:1px solid #64728c;background:#fdfaf4;color:#192d4a;cursor:pointer;border-radius:12px;font:600 15px/1.25 system-ui,sans-serif;padding:10px 16px}'+
      'button:focus-visible{outline:3px solid #d5821f;outline-offset:3px}button:hover{border-color:#263958;background:#eef5fc}'+
      '.open{background:#10233e;color:#f8f6ef;border:1px solid #bcc9d8;border-radius:24px;box-shadow:0 2px 7px #0d20352a;font-size:13px;padding:7px 14px;white-space:nowrap}'+
      '.inline{display:inline-flex;align-items:center;justify-content:center;min-height:44px;box-shadow:none;padding:6px 13px;margin:3px 0}'+
      '.inline.ldl-site{margin:0;padding:3px 5px;font-size:11px;color:#fff7f0;background:transparent;border:0;border-radius:4px}'+
      '.float.wishes-site{bottom:calc(84px + env(safe-area-inset-bottom))}'+
      '.open:hover{background:#293c57;border-color:#ffcf8d}.float{position:fixed;left:max(12px,env(safe-area-inset-left));bottom:calc(12px + env(safe-area-inset-bottom));z-index:50}'+
      'dialog{width:min(410px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;color:#142948;background:#fffdf8;border:1px solid #c2cfda;border-radius:18px;padding:clamp(17px,4vw,26px);box-shadow:0 12px 44px #02152944;text-align:left;margin:auto}'+
      'dialog::backdrop{background:#081728a3}h2{font:600 25px/1.18 Georgia,serif;margin:0 0 12px}p{margin:10px 0;font:15px/1.45 system-ui,sans-serif}p[role]{font-size:14px;color:#3e5366}'+
      '.actions{display:flex;gap:10px;margin-top:16px}.actions button{flex:1;background:#162d4a;color:white;border-color:#162d4a}.actions button:hover{background:#2c486b}'+
      '.close{display:block;color:#324766;background:none;border:0;text-decoration:underline;text-underline-offset:3px;margin:6px auto -10px;font-size:14px}'+
      '@media(max-height:450px){dialog{padding:14px 18px;width:min(610px,calc(100vw - 30px))}h2{font-size:22px;margin-bottom:6px}p{margin:5px 0}.actions{margin-top:8px}}');
    shadow.adoptedStyleSheets=[style];
    function el(type,txt,parent){
      const node=document.createElement(type);node.textContent=txt;parent.append(node);return node;
    }
    launch=el('button','Analytics',shadow);launch.type='button';launch.className='open';launch.setAttribute('aria-haspopup','dialog');
    modal=el('dialog','',shadow);modal.setAttribute('aria-labelledby','ga-heading');
    el('h2','Analytics choices',modal).id='ga-heading';
    el('p','Allow Google Analytics to use cookies to measure public page views, traffic sources and clicks? Google receives device and visit information. We leave out form answers and private pages.',modal);
    el('p','Your choice applies to this website for six months. Change it here anytime.',modal);
    status=el('p','',modal);status.setAttribute('role','status');
    const actions=el('div','',modal);actions.className='actions';
    el('button','Decline',actions).addEventListener('click',e=>{if(e.isTrusted)choose('decline');});
    el('button','Allow',actions).addEventListener('click',e=>{if(e.isTrusted)choose('allow');});
    const close=el('button','Close',modal);close.className='close';close.addEventListener('click',()=>modal.close());
    modal.addEventListener('close',()=>launch?.focus({preventScroll:true}));
    launch.addEventListener('click',()=>{updateChoice();modal.showModal();});
    const embedded=!['syas-main','wishes-site','lovers-site','fpb-site','nellie-site'].includes(name);
    const footer=embedded && (document.querySelector('body > footer,footer.site-footer') ||
      document.querySelector('footer:not(.office-window-bottom)'));
    // Use existing layout flow. Never cover shop, booking, pan or playback controls.
    if(place || (footer && footer.getClientRects().length)) {
      const anchor=place || footer.querySelector('.footer-links,.site-footer-links,.footer-meta,nav[aria-label="Footer"],nav[aria-label="Footer links"]') || footer;
      launch.classList.add('inline',name);
      if(!place){
        notice.setAttribute('data-analytics-inline','');
        anchor.append(notice);
      }
    }else {launch.classList.add('float',name);document.body.append(notice);}
    updateChoice();
  }
  function suspend(){
    generation++;
    stop();
    if(notice?.hasAttribute('data-analytics-slot'))notice.shadowRoot?.replaceChildren();
    else notice?.remove();
    notice=launch=modal=status=surface=measurement=null;
  }
  function acceptTag(response,version,path){
    if(version!==generation || path===null || path!==publicPath())return;
    const id=response?.headers?.get('X-Studio-GA4');
    if(response?.status!==204 || typeof id!=='string' || !/^G-[A-Z0-9]{6,20}$/.test(id)){suspend();return;}
    if(measurement!==id || surface!==path)suspend();
    measurement=id;surface=path;
    retireDefaultCookies();
    try {mount();if(launch && allowed())begin();} catch {suspend();}
  }
  if(siteDef){
    window.addEventListener('storage',e=>{
      if(e.key!==key && e.key!=='oracle_analytics_opt_out' && e.key!==null)return;
      if(optedOut()){stop(true);suspend();return;}
      updateChoice(); if(allowed())begin();else stop(true);
    });
    window.addEventListener('pagehide',()=>{suspend();last='';});
    window.addEventListener('pageshow',e=>{if(e.persisted)read();});
    document.addEventListener('visibilitychange',()=>{
      if(optedOut() || (frame && !allowed())){stop(true);updateChoice();}
    });
  }

  function count(kind) {
    if (optedOut()) return;
    const data = {site,kind,page,source,gap:kind==='view'?visitGap(site):0,operationId:crypto.randomUUID()};
    // Same one-use operation ID on retry. The host page never waits on metrics.
    const send=()=>fetch(endpoint,{method:'POST',mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',
      keepalive:true,cache:'no-store',redirect:'error',body:JSON.stringify(data)});
    const path=siteDef && kind==='view'?publicPath():null;
    const version=generation;
    if(siteDef && kind!=='view')sendGoogle(kind);
    send().catch(()=>navigator.onLine?send():undefined).then(response=>{
      if(path!==null && response)acceptTag(response,version,path);
    }).catch(()=>undefined);
  }
  function read() {
    if (document.prerendering) return;
    if (siteDef) {
      const path=publicPath();
      if(path!==lastPublic) {
        if(lastPublic!==undefined)suspend();
        lastPublic=path;
        last='';
      }
    }
    let id=name, label;
    const path=location.pathname.toLowerCase().replace(/^\/+|\/+$/g,'');
    if (name==='studio') {
      const slug=document.querySelector('[data-planet-visit]')?.getAttribute('data-planet-visit');
      if (!slug || slug!==path) return;
      if (Object.hasOwn(apps,slug)) id=apps[slug];
      else if (rooms.includes(slug)) id='desk-'+slug;
      else return;
      label=slug==='hive'?'members':slug==='jjs'?'classroom':'workspace';
    } else if (name==='hive-app' || name==='jjs-app') {
      if (name==='jjs-app' && !['','login'].includes(path)) return;
      // Skip a direct bookmark while it transfers to Studio, plus callbacks,
      // meeting links and other deep links into private member content.
      if (name==='hive-app' && (document.documentElement?.hasAttribute('data-opening-studio') ||
          !['','login','hive','branches','hive/members/login'].includes(path))) return;
      label=name==='hive-app'?'members':'classroom';
    } else {
      if (/^(api|admin|auth|login|sign-in|signin|oauth|account|guest|email|reset|invite|settings|studio|private|404)(\/|\.|$)/.test(path)) { page=null; last=''; return; }
      // Public-facing entry points only. Never count organizer results, family
      // portals, private notes or guest authorization screens as public pages.
      if (/^(results|register|request-access|invitation|parents?|family|portal|journal)(\/|\.|$)/.test(path)) { page=null; last=''; return; }
      if (name==='nellie-site' && path && !/^privacy\/?$/.test(path)) { page=null; last=''; return; }
      const key=path.endsWith('privacy.html')?'privacy':path.split('/')[0].replace(/\.html$/,'');
      label=Object.hasOwn(labels,key)?labels[key]:'other';
    }
    if (last===id+':'+label) return;
    site=id; page=label; source=last?'internal':referrer(); last=id+':'+label;
    count('view');
  }
  if (name==='studio') window.addEventListener('studio:workspace',read);
  else if (!['jjs-app','hive-app'].includes(name)) {
    window.navigation?.addEventListener('currententrychange',read);
    window.addEventListener('popstate',read);
    if(siteDef && document.documentElement && window.MutationObserver) {
      // App routers can change pages without a full load or a popstate event.
      let href=location.href;
      const sharedHome=name==='lovers-site' || name==='nellie-site';
      const refresh=()=>{
        const changedHome=sharedHome && publicPath()!==lastPublic;
        if(href!==location.href || changedHome || (notice && optedOut())){href=location.href;read();}
        if(notice && !notice.isConnected && surface===publicPath()){
          notice=launch=modal=status=null;
          mount();
        }
      };
      window.addEventListener('hashchange',refresh);
      if(!window.navigation || name==='oracle-site' || sharedHome || name==='fpb-site')new MutationObserver(refresh)
        .observe(document.documentElement,{childList:true,subtree:true,attributes:sharedHome,
          ...(sharedHome?{attributeFilter:['data-analytics-public']}:{})});
    }
    // These fixed events carry no form values, customer details or order references.
    // The forms signal receipt only after the server accepts the final submission.
    const goal = kind => { if (page && publicPath()!==null) count(kind); };
    if(name==='syas-main'){
      window.addEventListener('studio:planner-link',()=>goal('planner'));
      window.addEventListener('studio:website-interest',()=>goal('interest'));
      window.addEventListener('studio:build-received',()=>goal('buildlead'));
      window.addEventListener('studio:note-received',()=>goal('inquiry'));
    }
    if(name==='tne-site'){
      window.addEventListener('tne:quote-received',()=>goal('quote'));
      window.addEventListener('tne:note-received',()=>goal('inquiry'));
    }
    document.addEventListener('click',e=>{
      if (!page || !e.isTrusted || e.button!==0) return;
      const a=e.target.closest?.('a[href],button,[data-contact-open],[data-syas-action],[data-studio-action]');
      if (!a) return;
      if (name==='syas-main'){
        if(a.hasAttribute('data-build-start'))return; // Count the actual form opening.
        if(a.href && typeof a.href==='string'){
          let target;
          try {target=new URL(a.href);} catch {return;}
          if(target.origin===location.origin && /^\/website-planner\/?$/.test(target.pathname))
            return goal('planner');
          if((target.origin==='https://writewithpica.com' || target.origin==='https://www.writewithpica.com') ||
              (target.origin==='https://lwhela12.github.io' && /^\/AI-Screenwriting-Tool\/?$/.test(target.pathname)))
            return goal('pica');
        }
      }
      const action=a.getAttribute('data-syas-action') || a.getAttribute('data-studio-action');
      if (['book','contact','shop','signup','email','call','portfolio'].includes(action)) return count(action);
      if (a.hasAttribute('data-contact-open') || a.hasAttribute('data-build-start')) return count('contact');
      if (!a.href || typeof a.href !== 'string') return;
      let link;
      try { link=new URL(a.href); } catch { return; }
      if (link.protocol==='mailto:') return count('email');
      if (link.protocol==='tel:') return count('call');
      if (!['https:','http:'].includes(link.protocol)) return;
      const h=link.hostname,p=(link.pathname+link.hash).toLowerCase();
      if (at(h,'calendar.app.google') || at(h,'calendar.google.com') || at(h,'calendly.com') ||
          at(h,'vagaro.com') || /[/#](book|appointment|schedule|meet)(ing)?([.\/-]|$)/.test(p)) return count('book');
      if (at(h,'etsy.com') || /[/#](shop|store|checkout)([.\/-]|$)/.test(p)) return count('shop');
      if (/[/#](contact|inquiry|inquire|talk)([.\/-]|$)/.test(p)) return count('contact');
      if (/[/#](join|signup|sign-up|register|request-access)([.\/-]|$)/.test(p)) return count('signup');
    },true);
    if(name!=='syas-main' && name!=='tne-site')document.addEventListener('submit',e=>{
      if (page && e.isTrusted && e.target.matches('form[data-contact-form],form#contact-form,form[data-syas-inquiry]')) count('inquiry');
    },true);
  }
  document.addEventListener('prerenderingchange',read,{once:true});
  read();
})();
