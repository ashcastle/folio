// Exercise the actual Korean forms and verify each RPC completion. The primary
// workflow has already populated a private in-memory document for each editor.
export async function checkPresets({id,options,file,image,exportTo,select,click,wait,tick,q,error,log,closeDialog,snap,state,runFixture}) {
  const evidence=window.studioEvidence, rows=evidence.summary(), failed=[];
  rows.presets=[];
  async function use(key, fields={}) {
    const start=rows.steps.length;
    delete rows.lastFailure;
    try {
      await select(key,fields);
      const submit=q('#studio-detail button[type=submit]');
      if(!submit || submit.disabled)throw Error('No submit button');
      await click(submit);
      await wait(()=>rows.steps.length>start||!q('#studio-palette[open]')||q('#studio-palette[open] .studio-error')?.textContent,'preset '+key,15000);
      await tick(50);
      if(rows.steps.length===start)throw Error(error()||state()||'No command confirmation');
      if(id==='grid'&&key.startsWith('formulas.evaluate')){
        await wait(()=>q('#studio-palette[open] .studio-metrics')?.textContent==='결과 13,500','formula result '+key,3000);
      }
      if(id==='cad'&&(key==='area'||key==='dist')){
        const expected=key==='area'?['면적  9,600','둘레  400']:['거리  50'];
        await wait(()=>{
          const visible=[...document.querySelectorAll('#studio-palette[open] .studio-metrics')].map(node=>node.textContent);
          return expected.every(value=>visible.includes(value));
        },'Korean measurement '+key,3000);
      }
      evidence.completed(key);
      rows.presets.push([key,true]);
      await log('  OK',key,state()?.slice(0,98));
    }catch(e){
      failed.push(key);
      rows.presets.push([key,false]);
      await log('  FAIL',key,String(e).slice(0,190),rows.lastFailure||'');
      if(failed.length<3)await snap(id+'-failure-'+failed.length);
    }finally{
      if(q('#studio-palette[open]'))await closeDialog('#studio-palette');
    }
  }
  async function group(...entries) {
    for(const entry of entries){
      if(typeof entry==='string')await use(entry);
      else await use(...entry);
    }
  }
  switch(id){
    case 'word':
      await group('styles.apply',['edit.find',{text:'전시실'}],'insert.header','insert.pageNumber','layout.size',
        'review.wordCount','review.trackChanges',['text.insert',{text:'추적한 변경'}],'review.nextChange','review.acceptAndNext',
        ['text.insert',{text:'취소할 변경'}],'review.rejectAndNext','review.newComment','review.nextComment','review.resolveComment');
      break;
    case 'grid':
      await group('pivot.refresh','insert.pivotChart','selection.currentRegion','insert.chart','view.freezeTopRow','view.freezeFirstColumn',
        'view.freezePanes','home.autofitColumnWidth','home.autofitRowHeight',['cell.set',{cell:'J20',input:'예정'}]);
      await runFixture('file.new',{});
      for(const [cell,input] of [['A1','항목'],['B1','금액'],['A2','급여'],['B2','10000'],['A3','경비'],['B3','3500']])await use('cell.set',{cell,input});
      await group('formulas.evaluate','formulas.evaluateFormula','pageLayout.printArea',['pageLayout.printTitles',{which:'both'}],
        'pageLayout.printGridlines','pageLayout.printHeadings');
      await group('selection.currentRegion','insert.table','insert.pivotTable','cell.toggleCheckbox');
      break;
    case 'deck':
      await group('slide.new','slide.duplicate','slide.hide','slide.first','slide.last','design.slideSize',
        'design.background','design.headerFooter','transition.set','transition.applyAll');
      await runFixture('edit.selectAll',{});
      await group('animation.set','animation.preview');
      if(options.film){
        // Dedicated silent fixture, metadata only. Do not start playback.
        const video=new Uint8Array(await (await fetch('/fixture.mp4')).arrayBuffer());
        let data='';
        for(let i=0;i<video.length;i+=24576)data+=btoa(String.fromCharCode(...video.subarray(i,i+24576)));
        await runFixture('slide.first');
        await runFixture('insert.video',{name:'색상 견본.mp4',data});
        const info=await runFixture('media.info');
        if(!(info.width>0&&info.height>0&&info.durationMs>0))throw Error('Missing video dimensions or length');
        const exported=await exportTo('pptx');
        await file(new File([exported.bytes],'자료 확인.pptx'));
        await runFixture('slide.first');
        const copy=await runFixture('media.info');
        for(const key of ['width','height','durationMs'])if(copy[key]!==info[key])throw Error('Changed media '+key);
        rows.checks.push('video preserved '+info.width+'x'+info.height+' '+info.durationMs+'ms');
      }
      break;
    case 'pdf':
      await group('page.blank');
      break;
    case 'cad':
      await group(['dist',{x:20,y:20,endX:50,endY:60}],['area',{vertices:'0\t0\n120\t0\n120\t80\n0\t80'}]);
      await group('layer.new','layerstate.save','layerstate.restore','line','rectang','dimlinear','move');
      const line=await runFixture('line',{points:[[145,20],[185,20]]});
      await runFixture('select',line?.handle?{handles:[line.handle]}:{window:[[140,15],[190,25]]});
      await group('arrayrect','osnap','grid','zoom.in','zoom.out','zoom.extents');
      break;
    case 'photo':
      await use('select.editInQuickMaskMode');
      const photoTab=()=>q('.studio-tab[data-tool=photo][aria-selected=true] .studio-tab-name')?.textContent||'';
      await wait(()=>photoTab().startsWith('빠른 마스크 · '),'photo mask indicator');
      await snap('photo-mask');
      await use('select.editInQuickMaskMode');
      await wait(()=>photoTab()&&!photoTab().startsWith('빠른 마스크 · '),'photo mask cleared');
      const data=await runFixture('layer.list',{flat:true});
      await log('  pixels',JSON.stringify(data.layers.map(l=>[l.id,l.kind])).slice(0,142));
      await runFixture('layer.select',{layer:data.layers.at(-1).id});
      await group('layer.duplicate','image.imageRotation.90cw','image.imageRotation.90ccw',
        'image.imageRotation.180','image.imageRotation.flipCanvasHorizontal','image.imageRotation.flipCanvasVertical',
        'filter.blur.gaussianBlur','filter.sharpen.unsharpMask','image.adjustments.invert','image.autoTone',
        'image.autoContrast','image.autoColor','layer.removeBackground','layer.newAdjustmentLayer.brightnessContrast','layer.newAdjustmentLayer.exposure',
        'layer.newAdjustmentLayer.hueSaturation','layer.newAdjustmentLayer.blackWhite','tools.setColors','layer.new.group',
        'layer.new.layer','layer.renameLayer','view.fitOnScreen','view.actualPixels');
      await group(['file.new',{width:720,height:400,background:'transparent'}],['type.create',{text:'작업 확인',x:90,y:129,size:32}],
        'edit.freeTransform','image.crop','image.trim');
      break;
    case 'light':
      await group('develop.auto','develop.wb','develop.adjust','crop.aspect','crop.set','develop.autoBwMix',
        'photo.rotateLeft','photo.rotateRight','photo.rate','photo.label','photo.pick','version.create',
        'develop.copy','develop.paste',['develop.adjust',{delta:0.7}],'view.zoomFit','view.zoom100','view.beforeAfterSplit');
      await use('library.selectAll');
      if(rows.counts.selected!==2)throw Error('Source & virtual copy: '+JSON.stringify(rows.counts));
      for(const cmd of ['develop.matchExposure','develop.sync']){
        await use(cmd);
        await log('  updated',cmd,JSON.stringify(rows.counts));
        if(rows.counts.changed!==1)throw Error('Expected one edited copy via '+cmd);
        rows.checks.push('changed one other photo via '+cmd);
      }
      break;
    case 'effect':
      await group('layer.newText',['prop.addKey',{time:0,value:20}],['prop.addKey',{time:2,value:80}],
        ['prop.get',{time:1}],'comp.addMarker','comp.workArea','layer.newSolid','layer.newAdjustment','layer.newCamera','layer.newLight',
        'layer.new3dPrimitive','time.set','time.nextFrame','time.previousFrame','view.zoomIn','view.zoomOut','comp.new');
      break;
    case 'film':
      await group(['timeline.setTrack',{kind:'V',number:2,mode:'unlock'}],['timeline.setTrack',{kind:'V',number:2,mode:'lock'}])
      await group(['playhead.set',{seconds:0.25}],'sequence.addEditAllTracks','sequence.snap','markers.add','markers.markIn',
        ['playhead.set',{seconds:0.9}],'markers.markOut','captions.add','playhead.prevEdit','playhead.nextEdit',
        'playhead.start','playhead.end','sequence.addTracks','file.newBin','file.newSequence');
      break;
    case 'design':
      await group('preflight.run','file.new','layout.createGuides','layout.marginsAndColumns','frame.create','type.char');
      await runFixture('text.exitToFrame');
      await runFixture('edit.selectAll');
      await group('object.color','object.opacity','object.cornerOptions','view.screenMode','document.inspect');
      break;
    case 'fig':
      await runFixture('file.new',{name:'빈 화면'});
      await group('frame.create','frame.swapOrientation','frame.addBeside','shape.rectangle','fill.set','select.sameFill',
        'text.create','select.sameFont','layout.add','component.create','layout.fixSweep','view.zoomSelection','view.zoomFit',
        'design.audit','proto.present');
      break;
    case 'vector':
      await group('file.new','shape.rectangle','shape.ellipse','shape.star','shape.polygon','paint.setFill','paint.setStroke',
        'object.rotate','text.create','text.setText','type.createOutlines');
      await runFixture('select.all');
      await group('object.align','object.group','view.fitArtboard');
      await file(await image('배치 이미지.png'));
      await runFixture('select.all');
      for(const key of ['image.info','links.info']){
        const dims=await runFixture(key);
        await log('  '+key,JSON.stringify(dims).slice(0,210));
        if(dims.pixelWidth!==320||dims.pixelHeight!==180)throw Error('Lost embedded image dimensions');
        rows.checks.push(key+' 320x180');
      }
      break;
    case 'texture':
      await group('layer.add.fill','layer.add.paint','tool.select','viewport.frame','layer.duplicate','layer.visible','layer.blend',
        'layer.add.group','camera.add','camera.orbit','camera.view.front','camera.view.top','camera.view.right',
        'camera.orthographic','camera.perspective');
      break;
    case 'material':
      await group('graph.size','graph.seed','graph.comment.add');
      await runFixture('edit.selectAll');
      await group('graph.align','graph.frame.add','graph.rename','view.3d.frame','view.3d.resetCamera');
      const graph=await runFixture('session.inspect');
      for(const cmd of ['edit.duplicate','edit.duplicateWithoutLinks']){
        await runFixture('graph.select',{ids:[graph.graph.nodes[0].id]});
        await use(cmd);
      }
      await use('file.new');
      break;
    case 'sound': {
      // No playback, input device, recording or external file. Use the empty
      // range of an existing silent track to exercise clip selection and edit.
      await group('view.zoom_fit','view.zoom_in','view.zoom_out','transport.fast_forward','transport.rewind','transport.rtz',
        'track.new','mix.volume','mix.mute','mix.solo');
      const session=await runFixture('session.inspect');
      const track=session.tracks[0].id;
      const range={tracks:[track],start:0,end:48000};
      await runFixture('edit.select',range);
      await runFixture('edit.consolidate',range);
      const t=await runFixture('track.inspect',{track});
      const clip=t.clips[0].id;
      await runFixture('clip.inspect',{clip});
      await runFixture('edit.select',{...range,clips:[clip]});
      await use('clip.gain');
      await runFixture('edit.select',{...range,start:24000,end:24000});
      await use('edit.separate');
      await runFixture('edit.select',{...range,start:1000,end:21000});
      await use('edit.trim_to_selection');
      break;
    }
    case 'solid':
      await group('view.home','view.top','view.front','view.right','view.isometric','view.fit');
      await runFixture('file.new',{name:'설계 확인'});
      await group('document.units','sketch.create','sketch.rectangle.two_point','sketch.finish','solid.extrude',
        'sketch.create','sketch.circle.center','sketch.finish','solid.box','solid.cylinder','solid.sphere');
      break;
    case 'ani':
      await group(['timeline.goto',{frame:4}],'motion.set_ease','camera.add','camera.set');
      const camera=await runFixture('camera.info');
      if(!camera?.camera || Math.abs(camera.zoom-120)>.01)throw Error('Missing 120% camera');
      rows.checks.push('camera zoom 120%');
      await group('doc.info','layer.new','layer.rename','text.create',
        ['element.translate',{dx:14,dy:26}],'timeline.insert_frame','timeline.insert_keyframe',
        'timeline.resize_span','timeline.create_motion_tween','motion.set_key');
      await group('layer.new','draw.rect','element.set_fill','timeline.insert_frame','timeline.insert_keyframe','draw.ellipse',
        'timeline.goto','timeline.create_shape_tween');
      break;
    default: throw Error('Missing test plan for '+id)
  }
  if(!rows.presets.length)throw Error('Empty preset plan '+id);
  await snap(id+'-presets');
  return {rows,failed};
}

