// Explicit offline, read-only requests in a disposable test document. No file,
// network, playback, plug-in, model, device or destructive operations.
export const inspections = {
  ani: 'doc.info camera.info bone.info warp.info motion.info ease.info ease.list swatch.list data.list'.split(' '),
  cad: 'qselect.info blocks.list groups.list layerstate.list layout.list style.list dimstyle.list list status drawing.inspect count constraints.inspect'.split(' '),
  deck: 'guide.list format.state transition.list animation.list comment.list document.inspect slide.inspect shape.inspect media.info'.split(' '),
  design: 'endnote.list note.list transform.info article.list book.list form.list button.list changes.list condition.list conveyor.list strokeStyle.list states.list style.compositeFont.list style.list ink.list document.inspect document.list tool.list variables.list footnote.list anchor.list index.list anchored.list guide.list links.list font.list hyphenation.list bookmark.list'.split(' '),
  effect: 'edit.history.list layer.style.list keys.info markers.list mask.featherPoint.list effect.list renderQueue.list project.summary comp.info editor.state track.status warp.status objectMatte.status roto.status puppet.info essential.list item.metadata footage.info learn.list learn.state templates.list'.split(' '),
  fig: 'version.list doc.list page.list style.list variable.list component.list comment.list vector.edit.state vector.edit.bounds responsive.list annotation.list branch.list widget.list template.list tabGroup.list'.split(' '),
  film: 'perf.stats source.inspect project.inspect sequence.inspect state.inspect effects.list history.list captions.list mixer.inspect multicam.inspect essentialSound.inspect lut.list graphics.list fonts.list graphics.template.list media.status masks.list presets.list transcript.inspect events.list project.columns.list project.viewPreset.list'.split(' '),
  grid: 'control.list document.inspect selection.stats sheet.read cell.get history.list pivot.list'.split(' '),
  light: 'keyword.list keyword.info catalog.stats catalog.query develop.get develop.controls photo.allMetadata albums.list photo.inspect presets.list profiles.list history.list slideshow.templates.list denoise.photo.info activity.list map.state panel.info'.split(' '),
  material: 'session.inspect graph.node.info material.info graph.function.node.info'.split(' '),
  pdf: 'measure.info comment.list a11y.report'.split(' '),
  photo: 'session.inspect document.inspect layer.layerStyle.contours.list layer.list type.info shape.info path.list path.info layer.vectorMask.info brush.presets.list swatches.list type.characterStyle.list type.paragraphStyle.list view.colorSamplers.list channel.list image.adjustments.colorLookup.list pattern.list layerComp.list image.analysis.info measurementLog.list notes.list gradient.presets.list pattern.presets.list style.presets.list shape.presets.list tool.presets.list cloneSource.list document.presets.list slice.list layer.frame.info timeline.info variables.list curves.presets.list'.split(' '),
  solid: 'pointcloud.list frame.profile.list component.list joint.list joint.inspect contact.list motion.list explode.list document.inspect component.metadata view.list timeline.inspect parameters.list document.metadata sketch.inspect appearance.list material.list material.inspect render.lights.list render.status'.split(' '),
  sound: 'transport.status session.inspect track.inspect clip.inspect video.list'.split(' '),
  texture: 'layer.list alpha.list tool.state brush.preset.list camera.list swatch.list textureSet.list textureSet.inspect project.inspect material.list bake.highPoly.list resource.list resource.status mask.smart.list filter.list'.split(' '),
  vector: 'document.inspect stroke.widthProfile.list stroke.arrowheads.list graphicStyle.list swatch.list gradient.presets.list transparency.info effect.list threeD.bevels.list object.blend.info object.envelope.info view.proofSetup.list charStyle.list paraStyle.list type.compositeFonts.list type.kinsokuSets.list text.thread.info guide.list variable.list dataset.list document.info livePaint.info brush.list symbol.list pattern.list object.repeater.info attributes.info swatch.library.list flattener.presets.list object.expand.info svgInteractivity.info svgFilter.list colorTheme.list image.info links.list links.info pdf.preset.list slice.list webExport.presets.list assets.list perspective.presets.list addon.pathtools.inspect learn.list retype.list'.split(' '),
  word: 'format.state review.comments font.list styles.list styles.inspect view.state outline.state document.inspect arrange.bounds'.split(' '),
}

// Installed only by the macOS test runner in the top document. Observe the
// same RPC completions used by Folio. Keep identifiers and counts, not payloads.
export function monitorCommands(inspections, exerciseObjects, observeState=false) {
  if (self !== top) return
  const original = MessagePort.prototype.postMessage
  let port, pending = 0, next = 0
  const data = () => ({ steps: [], queries: [], cases: [], checks: [], recipes: [], exports: [], available: [] })
  let rows = data()
  MessagePort.prototype.postMessage = function (msg, ...rest) {
    // Native gestures and direct fixtures can precede the first menu
    // command. Capture the active editor's initial state port in those runs.
    if (observeState && msg?.type === 'rpc' && msg.op === 'state' && msg.seq > 0) port = this
    if (msg?.type === 'rpc' && msg.op === 'execute' && msg.seq > 0) {
      port = this
      pending++
      const track = ({data}) => {
        if (data?.type !== 'reply' || data.seq !== msg.seq) return
        this.removeEventListener('message', track)
        pending--
        if (!data.error && data.value?.done === msg.steps.length) {
          rows.steps.push(...msg.steps.map(s => s.id))
          const result=data.value.result
          rows.counts={changed:result?.changed,selected:typeof result?.selected==='number'?result.selected:undefined}
        }
        else rows.lastFailure=String(data.error||'no reply').slice(0,270)
      }
      this.addEventListener('message', track)
    }
    return original.call(this, msg, ...rest)
  }

  async function request(op, steps, args = {}) {
    const source = port, seq = --next
    // The host may still be refreshing its menus/dirty state. Serialize the
    // test channel with those reads, without retrying any accepted command.
    const read = () => new Promise((resolve, reject) => {
      const finish = ({data}) => {
        if (data?.type !== 'reply' || data.seq !== seq) return
        clearTimeout(timer)
        source.removeEventListener('message',finish)
        resolve(data)
      }
      const timer = setTimeout(() => {
        source.removeEventListener('message',finish)
        reject(Error('No response to '+op+' '+(steps?.[0]?.id || '')))
      }, observeState&&steps?.[0]?.id==='bake.run'?120000:14000)
      source.addEventListener('message',finish)
      original.call(source,{type:'rpc',seq,op,steps,...args})
    })
    for (let retry=0; retry<25; retry++) {
      const result = await read()
      if (result.error !== '이전 명령을 처리하고 있습니다.') return result
      await new Promise(resolve => setTimeout(resolve,80))
    }
    throw Error('Editor still busy: '+op)
  }
  window.studioEvidence = {
    start() { rows = data(); port = null },
    summary() { return rows },
    completed(key) { rows.recipes.push(key) },
    output(format) { rows.exports.push(format) },
    async current(){
      const reply=await request('state');
      if(reply.error)throw Error(reply.error)
      return reply.value
    },
    async fixture(key,params={}) {
      const result=await request('execute',[{id:key,params}])
      if(result.error || result.value?.done!==1)throw Error('Fixture '+key+' '+(result.error||'no reply'))
      rows.cases.push([key,true])
      return result.value.result
    },
    async newTab(id, trace) {
      const state=async ()=>{const r=await request('state'); if(r.error)throw Error(r.error);return r.value}
      const check=(ok,desc,info)=>{
        if(!ok)throw Error('Tab assertion failed: '+desc+' '+JSON.stringify(info).slice(0,600))
        rows.checks.push(desc)
      }
      const before=await state()
      const original=before.workspace?.id
      const old=s=>s.workspace?.items.find(x=>x.id===original)
      const names=s=>[s.workspace?.id,s.workspace?.items.map(x=>[x.id,x.dirty,x.name])]
      if(trace)await trace('before-new',JSON.stringify(names(before)))
      const params=({material:{newPackage:true,name:'둘째 그래프',size:256},ani:{width:321,height:230,fps:25},
        solid:{name:'둘째 설계'},photo:{width:71,height:65},deck:{blank:true},fig:{name:'둘째 보드'}})[id]||{}
      const key=id==='cad'?'officer.drawing':'file.new'
      const created=await request('execute',[{id:key,params}])
      if(created.error)throw Error(key+' failed: '+created.error)
      rows.cases.push([key,true])
      const after=await state()
      if(trace)await trace('after-new',JSON.stringify(names(after)))
      check(!!old(before)?.dirty,'unsaved first document '+id,names(before))
      check(after.workspace?.id!==original && after.workspace?.items.length===before.workspace.items.length+1 && old(after)?.dirty,
        'new retains unsaved document '+id,[names(before),names(after)])
      const selected=await request('workspace',[],{action:'select',documentId:original})
      const back=await state()
      check(!selected.error && back.workspace?.id===original && old(back)?.dirty,'switch back to edited '+id,[selected.error,names(back)])
      return rows
    },
    async cases(id, trace, fixtures) {
      const run = async (key, params={}) => {
        const inventory = await request('catalog')
        const cmd = inventory.value?.find(item=>item.id===key)
        if (!cmd || cmd.restricted || cmd.menuOnly) throw Error('Blocked fixture '+key)
        const answer = await request('execute', [{id:key,params}])
        const ok = !answer.error && answer.value?.done === 1
        rows.cases.push([key,ok])
        if (!ok) throw Error(key+' failed: '+answer.error)
        if (trace) await trace(key,JSON.stringify(answer.value.result??null).slice(0,340))
        return answer.value.result
      }
      const check = (valid,label) => {
        if (!valid) throw Error('Object assertion failed: '+label)
        rows.checks.push(label)
      }
      await exerciseObjects(id, run, check, async () => (await request('state')).value, fixtures)
      if (!fixtures.editing && (id==='ani' || id==='solid')) {
        const state = async () => (await request('state')).value?.workspace
        const before = await state(), original = before.id
        const current = s => s.items.find(d => d.id===original)
        check(current(before)?.dirty, 'unsaved fixture before new')
        await run('file.new',id==='ani'?{width:321,height:230,fps:25}:{name:'둘째 작업'})
        const after = await state()
        check(after.id!==original && after.items.length===before.items.length+1 && current(after)?.dirty,
          'new tab retains unsaved '+id+' '+JSON.stringify([before,after]))
        const selected = await request('workspace', [], {action:'select',documentId:original})
        check(selected.value?.workspace?.id===original && current(await state())?.dirty, 'switch back to edits')
        if (id==='ani') check((await run('doc.info')).stage.width===640,'previous stage dimensions')
        else check((await run('document.inspect')).bodies?.length>0,'previous solid bodies')
      }
      return rows
    },
    async inspect(id) {
      if (!rows.steps.length || !port || pending) throw Error('Unconfirmed commands in '+id)
      const inventory = await request('catalog')
      if (!Array.isArray(inventory.value)) throw Error(inventory.error || 'Invalid inventory')
      const cmds = new Map(inventory.value.map(cmd => [cmd.id,cmd]))
      rows.available = inventory.value.filter(c => !c.restricted && (c.enabled || c.menuEnabled)).map(c => c.id)
      // Use real IDs returned by this editor, including after reopening or changing tabs.
      const seen = new Map()
      const params = (key) => {
        const document = seen.get('document.inspect'), session = seen.get('session.inspect')
        switch (key) {
          case 'ease.info': {
            const motion = seen.get('motion.info'), track = motion?.tracks?.[0]
            return {layer:motion?.layer,frame:track?.keys?.[0]?.frame ?? 0,property:track?.property}
          }
          case 'shape.inspect': return {id:seen.get('slide.inspect')?.shapes?.[0]?.id}
          case 'graph.node.info': return {id:session?.graph?.nodes?.[0]?.id}
          case 'component.metadata': return {component:0}
          case 'timeline.inspect': return {feature:document?.timeline?.[0]?.id}
          case 'material.inspect': return {material:seen.get('material.list')?.materials?.[0]?.name}
          case 'track.inspect': return {track:session?.tracks?.[0]?.id}
          case 'addon.pathtools.inspect': {
            const path = document?.layers?.[0]?.children?.[0]
            return {id:path?.id,x:path?.bounds?.x ?? 0,y:path?.bounds?.y ?? 0}
          }
          default: return {}
        }
      }
      for (const key of inspections[id]) {
        const cmd = cmds.get(key)
        if (!cmd || cmd.restricted || cmd.menuOnly || !cmd.enabled) continue
        const result = await request('execute', [{id:key,params:params(key)}])
        const ok = !result.error && result.value?.done === 1
        if (ok) seen.set(key,result.value.result)
        rows.queries.push([key,ok, ok ? '' : String(result.error || 'invalid count').slice(0,160)])
      }
      return rows
    }
  }
}
