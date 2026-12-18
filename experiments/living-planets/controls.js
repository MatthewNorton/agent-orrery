'use strict';
(function () {
  const $=id=>document.getElementById(id);
  function start() {
    const L=window.AUR.living;
    const model=L.atlas(window.AUR.recording);
    const total=model.steps.length;
    const progress=$('progress');
    const dialog=document.querySelector('dialog');
    const dateFormat=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
    const date=step=>dateFormat.format(new Date(step.date+'T00:00:00Z'));
    const count=(number,word)=>number+' '+word+(number===1?'':'s');
    let state=L.snapshot(model,total), focus=null, selected=null, solo=false, extra=false, timer=null;
    const view=L.view($('globe'),model,select);

    function drawer(on) {
      $('rail').classList.toggle('open',on);
      $('drawer').setAttribute('aria-expanded',String(on));
      $('drawer').textContent=on?'Close':state.districts[focus]?'Files':'Districts';
    }
    function select(id,path) {
      stop();
      if (focus!==id) {
        $('list').scrollTop=0;
        solo=false;
      }
      focus=id;
      selected=path || null;
      extra=false;
      drawer(false);
      render({inspect:Boolean(path)});
    }
    function ranked(d) {
      return d.files.filter(file=>state.visits.has(file.path))
        .sort((a,b)=>state.visits.get(b.path)-state.visits.get(a.path) || a.slot-b.slot);
    }
    function row(title,label,value,action,active,isFile) {
      const button=document.createElement('button');
      button.innerHTML='<span><b></b><small></small></span><span class="count"></span>';
      button.querySelector('b').textContent=title;
      button.querySelector('small').textContent=label;
      button.querySelector('.count').textContent=value;
      if (isFile) {
        button.className='files';
        button.setAttribute('aria-pressed',String(active));
      } else {
        button.dataset.active=String(active);
        button.insertAdjacentHTML('beforeend','<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>');
      }
      button.onclick=action;
      $('list').append(button);
    }
    function inspector(files) {
      const list=$('list');
      const oldFocus=list.contains(document.activeElement);
      const scroll=list.scrollTop;
      list.replaceChildren();
      const d=state.districts[focus], all=focus===L.colony;
      const building=selected ? model.sites[model.files.get(selected).plot] : null;
      const kind=building && L.types[building.kind];
      $('location').textContent=d?'src / '+d.path.split('/')[1]:all?'src / settlement':'Agent Orrery / Planet';
      $('title').textContent=solo?kind:d?d.name:all?'Colony':'src';
      $('stats').textContent=d ? count(d.buildings,'file')+' · '+count(d.changes,'change') :
        count(state.districts.filter(item=>item.buildings).length,'district')+' · '+count(state.visits.size,'building');
      $('hint').innerHTML='<b>Drag</b> to orbit &nbsp; · &nbsp; <b>Scroll</b> to zoom &nbsp; · &nbsp; <b>Select</b> a '+(focus===null?'district':'building');
      if (solo) $('hint').innerHTML='<b>Drag</b> to orbit &nbsp; · &nbsp; <b>Scroll</b> to zoom';
      $('inspect').setAttribute('aria-pressed',String(solo));
      $('inspect').textContent=solo?'Return to site':'Inspect building';
      $('back').hidden=!d;
      $('another').hidden=!d;
      $('colony').hidden=focus!==null;
      $('landing').hidden=!all;
      $('watch').hidden=focus===null || !state.visits.size || (d && !selected);
      $('watch').textContent=selected?'Watch build':'Watch a build';
      $('wide').hidden=focus===null;
      $('tour').hidden=focus===null || matchMedia('(prefers-reduced-motion: reduce)').matches;
      $('readout').hidden=!selected && !(all && state.commit);
      if (selected) {
        $('readout-name').textContent=selected.slice(d.path.length);
        $('readout-status').textContent=extra?'Preview · extra deck':count(state.visits.get(selected),'change')+' · '+count(L.deckCount(state.visits.get(selected)),'deck');
      } else if (all && state.commit) {
        const {started,expanded}=L.growth(state);
        $('readout-status').textContent='Commit '+state.commit.hash;
        const changes=[];
        if (started) changes.push(count(started,'new building'));
        if (expanded) changes.push(count(expanded,'added deck'));
        $('readout-name').textContent=changes.join(' · ') || 'No new buildings or decks';
      }
      $('source').hidden=Boolean(d);
      $('legend').hidden=Boolean(d);
      $('legend').textContent=all?'One building per file. Each time the change count doubles, a new deck goes in.':'Routes link folders that changed in the same commit.';
      $('detail').hidden=!selected;
      $('heading').textContent=d ? 'Files in '+d.name : 'Districts';
      $('summary').textContent=d ? (d.buildings ? 'Select a file to see its building. Replay follows changes in this folder.' : 'No files yet. Advance the timeline to watch this district grow.') :
        all?'Pick a district to fly there, or select a building on the surface.':'Each folder forms a district. Select one to visit the colony.';
      if (!d) {
        for (const item of state.districts) {
          const active=Boolean(L.firstChange(state.commit,item));
          row(item.name,item.path.split('/')[1]+'/',count(item.buildings,'building'),()=>select(item.id),active,false);
        }
      } else {
        for (const file of files) {
          const visits=state.visits.get(file.path), last=model.steps[file.visits[visits-1]-1];
          row(file.path.slice(d.path.length),L.types[model.sites[file.plot].kind]+' · '+last.hash,count(visits,'change'),()=>{
            select(focus,file.path);
          },selected===file.path,true);
          if (selected!==file.path) continue;
          $('activity').textContent=extra?'Preview · extra deck':count(visits,'recorded change');
          $('filename').textContent=selected;
          $('last').textContent=extra?'Preview only. No files were changed.':'Last changed '+date(last)+' · '+last.hash;
          $('simulate').textContent=extra?'Undo preview':'Preview next deck';
        }
      }
      list.scrollTop=scroll;
      if (oldFocus) (list.querySelector('[aria-pressed=true]') || $('back')).focus({preventScroll:true});
    }

    function playLabel() {
      const running=timer!==null;
      const label=running?'Pause':state.step===total?'Replay growth':'Play growth';
      const icon=running?'M6 5h4v14H6zM14 5h4v14h-4z':'M6 4l13 8-13 8z';
      $('play').innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="'+icon+'"/></svg>'+label;
    }
    function render({instant=false,inspect=false,animate=false}={}) {
      const files=state.districts[focus] ? ranked(state.districts[focus]) : [];
      if (!state.visits.has(selected)) selected=files[0]?.path || null;
      if (!selected) solo=false;
      view.sync(state,focus,selected,{extra,instant,inspect,solo,animate});
      inspector(files); playLabel();
      progress.value=state.step;
      $('prev').disabled=state.step===0; $('next').disabled=state.step===total;
      $('latest').disabled=state.step===total && !extra;
      $('date').textContent=state.commit ? date(state.commit)+' · '+state.step+'/'+total : 'Before first change';
      $('step').textContent=state.commit ? state.commit.hash+' · '+count(state.commit.files.length,'file') : '0/'+total+' commits';
      progress.setAttribute('aria-valuetext',$('date').textContent+' '+$('step').textContent);
      Array.from($('bars').children).forEach((bar,i)=>bar.classList.toggle('past',i<state.step));
    }
    function stop() {
      clearInterval(timer); timer=null;view.pause();playLabel();
    }
    function seek(step,instant=false) {
      extra=false;
      state=L.snapshot(model,step);
      const animate=timer!==null && focus!==null;
      if (animate && state.districts[focus]) {
        selected=L.firstChange(state.commit,state.districts[focus]) || selected;
      }
      if (state.step===total) stop();
      render({instant,animate});
    }
    function toggle() {
      if (timer!==null) { stop(); return; }
      if (solo) { solo=false; render(); }
      if (state.step===total) seek(0,true);
      timer=setInterval(()=>seek(L.nextStep(model,state.step,focus)),focus===null ? 560 : 1650);
      playLabel();
    }
    progress.max=total;
    const max=Math.max(...model.steps.map(s=>s.files.length));
    for (const step of model.steps) {
      const bar=document.createElement('i');
      bar.style.height=(12+88*Math.sqrt(step.files.length/max))+'%';
      $('bars').append(bar);
    }
    $('scope').textContent='This preview uses '+total+' commits touching JavaScript and CSS in six src folders, from '+
      date(model.steps[0])+' to '+date(model.steps.at(-1))+'. It reads a local recording of Git history. No agents are running in the preview.';
    $('guide').onclick=()=>{stop();dialog.showModal();};
    $('play').onclick=toggle;
    $('prev').onclick=()=>{stop();seek(state.step-1);};
    $('next').onclick=()=>{stop();seek(state.step+1);};
    $('latest').onclick=()=>{stop();seek(total,true);};
    progress.oninput=()=>{stop();seek(Number(progress.value),true);};
    $('wide').onclick=$('colony').onclick=()=>{select(L.colony);view.wide();};
    $('landing').onclick=()=>{stop();drawer(false);view.landing();};
    function watch(event) {
      stop();
      if (!selected) {
        const candidates=model.sites.filter(s=>state.visits.has(s.path));
        const site=candidates.find(s=>s.kind===1 && L.deckCount(state.visits.get(s.path))===2) || candidates[0];
        if(!site) return;
        focus=site.district;
        selected=site.path;
      }
      solo=true;
      drawer(false);
      render({instant:true,inspect:true});
      view.watch(false);
      if(event) $('globe').focus();
      $('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    }
    $('watch').onclick=watch;
    $('finish').onclick=()=>{
      stop();drawer(false);render({instant:true,inspect:true});
      $('globe').focus();
    };
    $('inspect').onclick=()=>{stop();solo=!solo;render();drawer(false);};
    $('simulate').onclick=()=>{
      stop();extra=!extra;solo=true;render({instant:true,inspect:true});drawer(false);
      if(extra) {view.watch(true);$('globe').focus();}
    };
    $('reset').onclick=view.reset;
    $('back').onclick=()=>select(L.colony);
    $('another').onclick=()=>select((focus+1)%model.districts.length);
    $('plus').onclick=()=>view.zoom(.22);
    $('minus').onclick=()=>view.zoom(-.22);
    $('drawer').onclick=()=>drawer(!$('rail').classList.contains('open'));
    document.addEventListener('keydown',e=>{
      if (dialog.open) return;
      if (e.key==='Escape') {
        if ($('rail').classList.contains('open')) drawer(false);
        else if(!$('assembly').hidden) $('finish').click();
        else if(solo) $('wide').click();
        else view.reset();
      }
      if (e.code==='Space' && (e.target===$('globe') || e.target===document.body)) {
        e.preventDefault();
        if($('assembly').hidden) toggle();
        else $('build-play').click();
      }
    });
    document.addEventListener('visibilitychange',()=>{if(document.hidden) stop();});
    const busiest=state.districts.reduce((a,b)=>a.buildings>=b.buildings ? a : b);
    focus=L.colony;
    if (location.hash==='#construction') {watch();return;}
    if (location.hash==='#habitat') {
      focus=busiest.id;
      selected=busiest.files.find(file=>L.deckCount(file.visits.length)===2 && model.sites[file.plot].kind===0)?.path || busiest.files[0]?.path;
      solo=true;
    }
    drawer(false);
    render({instant:true,inspect:solo});
    if (solo) $('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  }
  try { start(); } catch (err) {
    $('loading').textContent='Could not start the preview. Check WebGL support and run the local build again.';
    console.error(err);
  }
})();
