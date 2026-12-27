// Executed only by the macOS WebKit harness on disposable projects. Keep
// the examples here explicit. The command catalog itself is not a test plan.
export async function exerciseObjects(id, run, expect, current, fixtures) {
  switch (id) {
    case 'fig': {
      const shape = await run('vector.create', {points:[[70,60],[260,60],[260,190],[70,190]],closed:true,name:'검사 사각형'})
      await run('vector.edit.begin', {id:shape?.id})
      await run('vector.edit.select', {vertices:[1]})
      const before = await run('vector.edit.bounds')
      await run('vector.edit.moveVertices', {vertices:[1],dx:35,dy:0})
      const after = await run('vector.edit.bounds')
      expect(after.x-before.x===35&&after.y===before.y, 'vertex moved outward')
      await run('vector.edit.state')
      await run('vector.edit.end')
      break
    }
    case 'photo': {
      await run('type.create', {x:12,y:50,size:17,text:'레이어',name:'제목'})
      const layer = await run('type.info')
      expect(layer.text==='레이어','Korean type layer')
      await run('type.setStyle', {size:19})
      await run('type.createWorkPath')
      const outlines=(await run('path.info',{name:'work'})).path.subpaths
      expect(outlines.length>2&&outlines.every(p=>p.closed&&p.knots.length>=2),'Korean text converted to closed paths')
      await run('shape.create',{kind:'rect',rect:[5,5,36,24]})
      const shape = await run('shape.info')
      expect(shape.kind==='rect','shape layer')
      await run('layer.frame.convert',{name:'사진 틀'})
      const frame=await run('layer.frame.info')
      expect(frame.name==='사진 틀'&&String(frame.frame)==='5,5,36,24','Korean frame and rectangle bounds')
      const layers=async()=> (await run('layer.list',{flat:true})).layers
      await run('layer.new.layer',{name:'Layer 17'})
      await run('layer.new.layer')
      await run('layer.duplicate')
      const savedNames=(await layers()).map(l=>l.name)
      expect(shape.name==='사각형 1','generated shape name')
      expect(['Layer 17','레이어 18','레이어 18 복사본','사진 틀'].every(n=>savedNames.includes(n)),'new names without altering supplied English names')
      await run('edit.undo')
      expect(!(await layers()).some(l=>l.name==='레이어 18 복사본'),'undo duplicate')
      await run('edit.redo')
      expect(JSON.stringify((await layers()).map(l=>l.name))===JSON.stringify(savedNames),'layer names and order after redo')
      break
    }
    case 'effect': {
      const layer = await run('layer.newSolid',{name:'배경',color:'#8060ca',width:320,height:240})
      const mask = await run('mask.new',{layer:layer.layer,vertices:[[10,10],[160,10],[160,130],[10,130]],closed:true})
      const args = {layer:layer.layer,mask:mask?.mask??mask?.id}
      await run('mask.setRoundness',{...args,roundness:8})
      const points=async()=>(await run('mask.featherPoint.list',args)).points
      expect((await points()).length===0,'empty feather before editing')
      const {index}=await run('mask.featherPoint.add',{...args,segment:0,t:.4,radius:9})
      expect((await points())[index].radius===9,'outer feather radius')
      await run('mask.featherPoint.set',{...args,index,radius:-6,tension:75})
      expect((await points())[index].radius===-6,'inner feather radius')
      await run('edit.undo')
      expect((await points())[index].radius===9,'feather undo')
      await run('edit.redo')
      expect((await points())[index].radius===-6,'feather redo')
      await run('mask.featherPoint.remove',{...args,index})
      expect((await points()).length===0,'removing one feather point')
      // Rounded rectangles have eight segments. Segment 3 remains on the open path.
      for(const segment of [0,3,7])await run('mask.featherPoint.add',{...args,segment,t:0.25,radius:12,tension:25})
      const original=await points()
      await run('mask.setClosed',{...args,closed:false})
      const opened=await points()
      expect(JSON.stringify(original.map(p=>[p.segment,p.onPath]))==='[[0,true],[3,true],[7,true]]','three visible feather points on rounded rectangle')
      const hidden=original.map(p=>p.segment===7?{...p,onPath:false}:p)
      expect(JSON.stringify(opened)===JSON.stringify(hidden),'only the closing feather point is hidden, all values intact: '+JSON.stringify(opened))
      await run('mask.setClosed',{...args,closed:true})
      expect(JSON.stringify(await points())===JSON.stringify(original),'reclose restores exact feather segments, radii and tension')
      break
    }
    case 'light': {
      await run('keyword.create',{name:'여행',parent:null})
      await run('keyword.edit',{keyword:'여행',name:'부산',synonyms:['바다']})
      const info = await run('keyword.info',{keyword:'부산'})
      expect(info.synonyms.includes('바다'),'synonym persisted')
      const scope=async text=>(await run('catalog.query',{filter:{text}})).total
      await run('photo.setMeta',{keywords:['부산']})
      const tagged=await scope('부산')
      expect(tagged>0&&await scope('kw:바다')===tagged,'keyword synonyms in library search')
      expect(await scope('camera:바다')===0&&await scope('name:바다')===0,'keyword synonyms stay out of unrelated fields')
      await run('keyword.rename',{from:'부산',to:'부산항'})
      const renamed=await run('keyword.list')
      expect(renamed.some(k=>k.name==='부산항'&&k.count===tagged)&&!renamed.some(k=>k.name==='부산'),'rename updates existing metadata')
      expect(await scope('kw:바다')===tagged,'rename retains the synonym index')
      break
    }
    case 'solid': {
      await run('sketch.create',{plane:'XY'})
      const rect=await run('sketch.rectangle.two_point',{p0:[0,0],p1:[45,30]})
      expect(new Set(rect.created.points).size===4&&new Set(rect.created.curves).size===4,'CAD profile has four points and four straight edges')
      await run('sketch.inspect')
      expect((await run('sketch.finish')).profiles===1,'one closed profile')
      break
    }
    case 'vector': {
      const path=await run('path.create',{anchors:[{x:20,y:30},{x:140,y:30},{x:140,y:130},{x:20,y:130}],closed:true})
      const p=await run('addon.pathtools.inspect',{id:path.id,x:21,y:30})
      expect(p.closed&&Math.abs(p.length-440)<0.1,'closed path length')
      const group=await run('livePaint.make',{ids:[path.id]})
      const info=await run('livePaint.info',{id:group?.id??group?.group})
      expect(info.faces?.length>0,'closed live paint region')
      await fixtures.openPicture()
      const links=(await run('links.list',{show:'embedded'})).links
      expect(links.length===1,'embedded image appears in links')
      const ref={id:links[0].id}
      const picture=await run('image.info',ref)
      const link=await run('links.info',ref)
      expect(!picture.linked&&picture.pixelWidth===320&&picture.pixelHeight===180,'embedded picture dimensions')
      expect(link.id===picture.id&&link.status==='embedded'&&link.pixelWidth===320,'link information matches picture')
      break
    }
    case 'ani': {
      await run('layer.new',{name:'고정점'})
      const shape=await run('draw.rect',{x:100,y:100,w:160,h:120,object:true})
      const element=shape?.element??shape?.id
      const created=await run('warp.add',{element,resolution:8})
      const pin=await run('warp.pin_add',{element:created.element,x:144,y:157})
      await run('warp.pin_move',{element:created.element,pin:pin.pin,dx:9,dy:12})
      const readPin=async()=> (await run('warp.info',{element:created.element})).pins.find(p=>p.pin===pin.pin)?.at
      expect(String(await readPin())==='153,169','mesh deformation follows pin')
      await run('edit.undo')
      expect(String(await readPin())==='144,157','mesh pin undo')
      await run('edit.redo')
      expect(String(await readPin())==='153,169','mesh pin redo')
      await run('layer.new',{name:'채우기'})
      const loop = await run('paint.lasso_fill',{points:[[30,40],[150,40],[135,80],[30,90]],color:'#2068a8',object:true})
      expect(loop.mode==='normal' && loop.elements?.length===1 && loop.elements[0]===loop.element,'closed lasso fill')
      break
    }
    case 'material': {
      await run('file.new',{kind:'function'})
      const node=await run('graph.function.edit',{edit:{action:'add',operation:'const_float1',at:[0,0]}})
      const readNode=async()=>JSON.parse((await run('graph.function.node.info',{id:node.id})).text).node
      const start=await readNode()
      expect(start.op==='const_float1'&&start.id===node.id,'material function operation and identity')
      await run('graph.function.edit',{edit:{action:'move',ids:[node.id],by:[54,-13]}})
      expect(String((await readNode()).pos)==='54,-13','signed node translation')
      await run('edit.undo')
      expect(String((await readNode()).pos)==='0,0','node translation undo')
      await run('edit.redo')
      expect(String((await readNode()).pos)==='54,-13','node translation redo')
      break
    }
    case 'grid': {
      // A moved formula and a reference to that cell must both survive undo.
      const read=async range=>(await run('sheet.read',{range})).values
      await run('range.setValues',{range:'M4:N6',values:[['수량','단가'],[4,750],[5,900]]})
      await run('range.fill',{range:'O5:O6',input:'=M5*N5'})
      const filled=(await run('sheet.read',{range:'O5:O6',formulas:true})).values
      expect(filled[0][0]==='=M5*N5'&&filled[1][0]==='=M6*N6','fill uses destination as formula origin')
      await run('cell.set',{cell:'P5',input:'=SUM(O5:O6)'})
      expect((await read('P5'))[0][0]===7500,'relative fill and total')
      await run('range.move',{range:'M4:O6',to:'M8'})
      expect((await read('O9:O10'))[1][0]===4500,'moved formulas keep references')
      await run('cell.set',{cell:'N10',input:'1000'})
      expect((await read('P5'))[0][0]===8000,'dependent follows the moved range')
      await run('edit.undo')
      expect((await read('P5'))[0][0]===7500,'undo source edit')
      await run('edit.redo')
      expect((await read('P5'))[0][0]===8000,'redo source edit')
      const original='신청서\n합계와 납기일\n확인'
      await run('cell.set',{cell:'M13',input:original})
      expect((await read('M13'))[0][0]===original,'preserve Hangul and explicit newlines')
      const currentSheet=async()=> (await run('sheet.read',{range:'A1'})).sheet
      const prev=await currentSheet()
      await run('home.insertSheet',{name:'Quarterly Report'})
      expect(await currentSheet()==='Quarterly Report','user-supplied sheet name')
      await run('home.insertSheet')
      expect(/^시트\d+$/.test(await currentSheet()),'Korean automatic sheet name')
      await run('edit.undo')
      expect(await currentSheet()==='Quarterly Report','undo add, retain the supplied sheet name')
      await run('edit.undo')
      expect(await currentSheet()===prev&&(await read('P5'))[0][0]===8000,'restore formula sheet after insertion undo')
      break
    }
    case 'deck': {
      const created=await run('shape.insert',{preset:'roundRect',rect:[160,140,126,54],text:'한글 설명'})
      const id=created.id, ids=[id]
      const box=async()=>(await run('shape.inspect',{id})).box
      const before=await box()
      await run('shape.move',{ids,dx:36,dy:-21})
      const moved=await box()
      expect(Math.abs(moved.x-before.x-36)<0.05&&Math.abs(moved.y-before.y+21)<0.05,'slide object position')
      await run('shape.resize',{ids,w:219,h:96})
      const resized=await box()
      expect(Math.abs(resized.w-219)<0.05&&Math.abs(resized.h-96)<0.05,'independent width and height')
      await run('edit.undo')
      expect(JSON.stringify(await box())===JSON.stringify(moved),'resize undo preserves move')
      await run('edit.redo')
      expect(JSON.stringify(await box())===JSON.stringify(resized),'resize redo')
      const table=await run('insert.table',{rows:3,cols:3,rect:[40,310,320,132]})
      const info=async()=>(await run('shape.inspect',{id:table.id})).shape.kind
      const snapshot=await info()
      expect(snapshot.rows.length===3&&snapshot.cols.length===3,'initial slide table')
      await run('table.merge',{id:table.id,from:[0,0],to:[0,1]})
      const merged=await info()
      expect(merged.rows[0].cells[0].gridSpan===2&&merged.rows[0].cells[1].hMerge,'table merge spans two adjacent cells')
      await run('table.split',{id:table.id,cell:[0,0]})
      const split=await info()
      expect(split.rows[0].cells.every(c=>c.gridSpan===1&&!c.hMerge),'table split returns individual cells')
      await run('table.insertRowBelow',{id:table.id,row:1})
      await run('table.insertColumnRight',{id:table.id,col:1})
      const expanded=await info()
      expect(expanded.rows.length===4&&expanded.cols.length===4&&expanded.rows.every(r=>r.cells.length===4),'table row and column insertion')
      if (fixtures.video) {
        const data=await fixtures.video()
        const placed=await run('insert.video',{name:'전시 안내.mp4',data,rect:[400,310,160,96]})
        const media=await run('media.info',{id:placed.id})
        expect(media.video&&media.bytes===atob(data).length,'embedded clip descriptor')
        await run('media.options',{ids:[placed.id],loop:true,autoplay:false})
        const configured=await run('media.info',{id:placed.id})
        expect(configured.options.loop&&!configured.options.autoplay,'video options saved without playback')
      }
      break
    }
    case 'word': {
      const doc=()=>run('document.inspect',{text:true})
      await run('insert.table',{rows:2,cols:3})
      await run('text.insert',{text:'삼성동 회의실'})
      await run('table.shading',{color:'CFE5FF'})
      await run('table.cellAlign',{value:'center'})
      await run('table.cellMargins',{top:4,left:7,right:7,bottom:4})
      await run('table.rowHeight',{height:28,rule:'atLeast'})
      await run('table.columnWidth',{width:134})
      await run('table.altText',{title:'장소별 참석자',text:'행사 안내'})
      await run('table.repeatHeader')
      await run('table.insertRowBelow')
      await run('table.insertColumnRight')
      const room=(await doc()).blocks.find(b=>b.type==='table'&&JSON.stringify(b.cells).includes('삼성동 회의실'))
      expect(room?.rows===3&&room.cols===4,'table dimensions and Korean content after structural changes')
      const c=await run('review.newComment',{text:'장소 확인'})
      await run('review.reply',{id:c.id,text:'4층으로 변경'})
      const comments=()=>run('review.comments')
      const thread=await comments(),all=JSON.stringify(thread)
      expect(thread.some(item=>item.parent===c.id&&item.text==='4층으로 변경'),'reply belongs to the new comment')
      expect(thread.filter(item=>item.parent===c.id||item.id===c.id).every(item=>item.author==='사용자'),'localized default author')
      expect(all.includes('장소 확인')&&all.includes('4층으로 변경'),'comment with Korean reply')
      await run('edit.undo')
      expect(!JSON.stringify(await comments()).includes('4층으로 변경'),'undo reply')
      await run('edit.redo')
      expect(JSON.stringify(await comments()).includes('4층으로 변경'),'redo reply')
      break
    }
    case 'pdf': {
      const pages=async()=> (await current()).pages
      await run('page.blank',{count:4,width:210,height:297})
      expect(await pages()===4,'four A4 pages')
      await run('page.duplicate')
      expect(await pages()===5,'duplicate selected page')
      await run('page.rotate')
      await run('page.rotate_ccw')
      await run('edit.undo')
      await run('edit.redo')
      await run('page.reverse')
      await run('page.copyRange',{first:2,last:4})
      expect(await pages()===3,'extract inclusive page range')
      await run('view.last_page')
      await run('view.first_page')
      break
    }
    case 'cad': {
      const d=await run('dist',{p1:[20,20],p2:[50,60]})
      expect(Math.abs(d.distance-50)<1e-5,'3–4–5 distance in drawing units')
      const a=await run('area',{points:[[0,0],[50,0],[50,24],[0,24]]})
      expect(Math.abs(a.area-1200)<1e-4,'closed rectangle area')
      const circle=await run('circle',{center:[140,50],radius:8})
      const handles=circle.handles||[circle.handle]
      const info=async()=>run('properties',{handles})
      const before=JSON.stringify(await info())
      await run('move',{handles,delta:[9,13]})
      const moved=JSON.stringify(await info())
      const checkCircle=(data,x,y,r)=>{
        const item=data.objects[0],center=item.geometry.center
        expect(item.geometry.type==='circle'&&Math.abs(center.x-x)<1e-6&&Math.abs(center.y-y)<1e-6&&
          Math.abs(item.geometry.radius-r)<1e-6&&Math.abs(item.area-Math.PI*r*r)<1e-5,'circle center, radius and area '+x+','+y)
      }
      checkCircle(JSON.parse(moved),149,63,8)
      await run('undo')
      expect(JSON.stringify(await info())===before,'CAD move undo')
      await run('redo')
      expect(JSON.stringify(await info())===moved,'CAD move redo')
      await run('rotate',{handles,base:[90,30],angle:90})
      await run('scale',{handles,base:[90,30],factor:1.5})
      const reflected=await run('mirror',{handles,p1:[80,0],p2:[80,60]})
      checkCircle(await info(),40.5,118.5,12)
      checkCircle(await run('properties',{handles:reflected.handles}),119.5,118.5,12)
      break
    }
    case 'design': {
      const original='첫 줄을 확인하세요.'
      const created=await run('frame.create',{rect:[60,240,490,300],content:'text',text:original})
      const story=async()=>run('story.get',{frame:created.id})
      const first=await story()
      expect(first.text===original,'frame story in Korean')
      await run('story.replaceRange',{story:first.id,start:0,end:new TextEncoder().encode('첫').length,text:'다음'})
      expect((await story()).text==='다음 줄을 확인하세요.','UTF-8 story replacement')
      await run('edit.undo')
      expect((await story()).text===original,'story undo')
      await run('edit.redo')
      expect((await story()).text==='다음 줄을 확인하세요.','story redo')
      await run('object.stroke',{ids:[created.id],weight:2,align:'inside'})
      await run('object.opacity',{ids:[created.id],opacity:.75})
      await run('transform.info',{ids:[created.id]})
      break
    }
    case 'texture': {
      const layers=async()=>run('layer.list')
      const original=await layers()
      await run('layer.duplicate')
      await run('layer.rename',{name:'금속 바탕'})
      const tagged=JSON.stringify(await layers())
      expect(tagged.includes('금속 바탕'),'name on copied surface layer')
      await run('layer.visible',{visible:false})
      expect(JSON.stringify(await layers())!==tagged,'hide copied surface')
      await run('edit.undo')
      expect(JSON.stringify(await layers())===tagged,'restore visibility')
      await run('edit.undo')
      await run('edit.undo')
      expect(JSON.stringify(await layers())===JSON.stringify(original),'restore original layer stack')
      break
    }
    case 'sound': {
      // Only track and empty region metadata. No notes, external media, recording or playback.
      const tracks=async()=>(await run('session.inspect')).tracks
      const base=await tracks()
      const track=base[0].id
      await run('track.rename',{track,name:'발표자'})
      expect((await tracks())[0].name==='발표자','renamed first track')
      await run('track.height',{tracks:[track],height:'small'})
      await run('track.color',{tracks:[track],color:[32,113,158]})
      await run('track.move',{track,to:1})
      const moved=await tracks()
      expect(moved[1].id===track&&moved.length===base.length,'track ordering')
      await run('edit.undo')
      expect((await tracks())[0].id===track,'track move undo')
      await run('edit.redo')
      expect((await tracks())[1].id===track,'track move redo')
      await run('track.new',{kind:'midi',count:1,name:'빈 영역'})
      const timeline=(await tracks()).find(t=>!base.some(b=>b.id===t.id))
      const {clip}=await run('midi.new_clip',{track:timeline.id,start:100,end:2100})
      const region=async()=>run('clip.inspect',{clip})
      const original=await region()
      expect(original.notes===0&&original.start===100&&original.end===2100,'empty clip duration')
      await run('clip.rename',{clip,name:'제목 확인'})
      expect((await region()).name==='제목 확인','renamed empty region')
      await run('edit.undo')
      expect((await region()).name===original.name,'empty region rename undo')
      break
    }
    case 'film': {
      const inspect=async()=>JSON.stringify(await run('sequence.inspect'))
      await run('playhead.set',{seconds:.25})
      const marker=await run('markers.add',{target:'program',name:'자료 화면',comment:'두 번째 장면 확인'})
      expect((await inspect()).includes('자료 화면'),'sequence marker')
      await run('markers.edit',{target:'program',marker:marker.marker,name:'도입부',comment:'첫 번째 장면 확인'})
      expect((await inspect()).includes('도입부'),'marker edit')
      await run('markers.delete',{target:'program',marker:marker.marker})
      expect(!(await inspect()).includes('도입부'),'marker removal')
      await run('edit.undo')
      expect((await inspect()).includes('도입부'),'marker restored')
      break
    }
    default: throw Error('No object fixture for '+id)
  }
}

