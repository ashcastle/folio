// Runs after making a real edit in the WKWebView workflow. Check the format
// chooser itself, then examine bytes from each of the offered single exports.
// Reading a header alone is weaker than reopening the project (tested separately).
export async function checkExports({id, check, click, wait, q, error, closeDialog, exportTo, log, dimensions}) {
  const expected = {
    word: 'docx pdf odt md rtf txt png', grid: 'xlsx csv tsv json',
    deck: 'pptx pdf deckcraft ppsx potx rtf txt gif', pdf: 'pdf',
    photo: 'pcraft png jpg webp psd ora tiff', light: 'olight jpg png webp tiff psd xmp',
    vector: 'vectorcraft svg png pdf eps ai dxf jpg', fig: 'figcraft png svg pdf jpg fig',
    cad: 'dxf dwg png pdf svg', solid: 'sc stl 3mf step obj', design: 'designcraft pdf epub pptx',
    ani: 'anicraft png svg gif webp apng lottie', material: 'mcraft mcmat png zip',
    texture: 'tcraft png zip glb obj', film: 'fcproj', effect: 'ecproj', sound: 'scraftz'
  }[id].split(' ')
  await click('#studio-send')
  await wait(() => q('#studio-delivery[open] #studio-format') || error(), 'format list')
  const actual = [...q('#studio-format').options].map(o => o.value)
  await closeDialog('#studio-delivery')
  check(expected.every(x => actual.includes(x)) && actual.every(x => expected.includes(x) || x==='zip'), 'export options '+actual.join(','))
  const failures=[]
  for (const ext of expected) {
    try {
      const verify=(ok,what)=>{if(!ok)throw Error(what)}
      let f=await exportTo(ext)
      if (id==='film' || id==='effect') {
        // Both fixtures include an image. Test the portable bundle and
        // the separate editor file with original sources turned off.
        const include=q('#studio-include input'),pkg=id==='film'?'fcpkg':'ecpkg'
        verify(include?.checked && f.name.endsWith('.'+pkg),'portable extension '+f.name)
        const bytes=new Uint8Array(f.bytes)
        const header=new DataView(bytes.buffer).getUint32(8,true)
        const entries=JSON.parse(new TextDecoder().decode(bytes.subarray(12,12+header)))
        verify(new TextDecoder().decode(bytes.subarray(0,8))===(id==='film'?'OFCFILM1':'OFCEFF01') &&
          entries.length>=2 && entries[0][0].endsWith('.'+ext) &&
          entries.every(([,size])=>size>0) && entries.reduce((n,e)=>n+e[1],12+header)===bytes.length,'portable manifest')
        await log('  verified',pkg,bytes.length)
        await click(include)
        try { f=await exportTo(ext) } finally { if (!include.checked)await click(include) }
      }
      verify(f.name.toLowerCase().endsWith('.'+ext), 'extension '+f.name)
      const b=new Uint8Array(f.bytes)
      const view=new DataView(b.buffer,b.byteOffset,b.byteLength)
      const decode=data=>new TextDecoder().decode(data)
      const head=decode(b.subarray(0,160)), tail=decode(b.subarray(-128))
      const xml=content=>{
        const parsed=new DOMParser().parseFromString(content,'application/xml')
        verify(parsed.documentElement && !parsed.querySelector('parsererror'), 'invalid XML')
        return parsed.documentElement
      }
      const zip=()=>{
        const files=window.fflate.unzipSync(b)
        verify(Object.keys(files).length>0,'empty archive')
        return files
      }
      const image=async()=>{
        const size=await dimensions(f)
        verify(/^[1-9]\d*x[1-9]\d*$/.test(size),'decoded dimensions '+size)
      }
      switch(ext) {
        case 'odt':
        case 'docx':
        case 'xlsx':
        case 'pptx':
        case 'potx':
        case 'ppsx': {
          const files=zip()
          const part={docx:'word/document.xml',xlsx:'xl/workbook.xml',odt:'content.xml'}[ext] || 'ppt/presentation.xml'
          verify(files[part]?.length>0, 'missing '+part)
          if (ext!=='odt') {
            const types=decode(files['[Content_Types].xml'])
            const kind=({ppsx:'slideshow',potx:'template',pptx:'presentation'})[ext]
            verify(types.includes(part) && (!kind||types.includes('presentationml.'+kind+'.main+xml')),'main content type')
          }
          for(const [name,value] of Object.entries(files)) {
            if (!/\.(?:rels|xml)$/i.test(name))continue
            try { xml(decode(value)) } catch { throw Error('malformed '+name) }
          }
          break
        }
        case 'png':case 'gif':case 'jpg':case 'webp':case 'apng':
          verify(ext==='jpg'?b[0]===255&&b[1]===216:ext==='gif'?head.startsWith('GIF8'):
            ext==='webp'?head.startsWith('RIFF')&&head.slice(8,12)==='WEBP':b[0]===137&&head.slice(1,4)==='PNG','image signature')
          if(ext==='apng')verify(head.includes('acTL'),'missing animation control')
          await image()
          break
        case 'ora': {
          const files=zip()
          verify(decode(files.mimetype).trim()==='image/openraster'&&xml(decode(files['stack.xml'])).localName==='image','ORA stack')
          break
        }
        case 'epub': {
          const files=zip()
          const entry=xml(decode(files['META-INF/container.xml'])).getElementsByTagNameNS('*','rootfile')[0]
          verify(decode(files.mimetype).trim()==='application/epub+zip'&&files[entry.getAttribute('full-path')]?.length,'EPUB package')
          for(const [name,value] of Object.entries(files))if(/\.(opf|xhtml)$/.test(name))xml(decode(value))
          break
        }
        case '3mf': {
          const files=zip()
          verify(Object.entries(files).some(([key,value])=>/\.model$/i.test(key)&&xml(decode(value)).getElementsByTagNameNS('*','triangle').length>0),'3MF mesh')
          break
        }
        case 'zip':case 'mcraft':case 'scraftz': zip();break
        case 'pdf':verify(head.startsWith('%PDF-')&&tail.includes('%%EOF'),'PDF signature');break
        case 'svg':verify(xml(decode(b)).localName==='svg','SVG');break
        case 'xmp':xml(decode(b));break
        case 'psd':verify(head.startsWith('8BPS')&&view.getUint32(14)>0&&view.getUint32(18)>0,'PSD header');break
        case 'tiff':verify(view.getUint32(0)===0x49492a00 ||view.getUint32(0)===0x4d4d002a,'TIFF signature');break
        case 'csv':case 'tsv':verify(decode(b).includes(ext==='tsv'?'\t':','),'delimiter');break
        case 'md':case 'txt':verify(new TextDecoder('utf-8',{fatal:true}).decode(b).trim().length>0,'text');break
        case 'rtf':verify(head.startsWith('{\\rtf')&&tail.trim().endsWith('}'),'RTF group');break
        case 'json':verify(typeof JSON.parse(decode(b))==='object','JSON');break
        case 'step':verify(head.includes('ISO-10303-21;')&&tail.includes('END-ISO-10303-21;'),'STEP');break
        case 'stl':verify(84+50*view.getUint32(80,true)===b.length||head.startsWith('solid '),'STL facets');break
        case 'obj':verify(/^v\s/m.test(decode(b))&&/^f\s/m.test(decode(b)),'OBJ geometry');break
        case 'glb':verify(head.startsWith('glTF')&&view.getUint32(8,true)===b.length,'GLB length');break
        case 'dxf':verify(head.includes('SECTION')&&tail.includes('EOF'),'DXF');break
        case 'dwg':verify(/^AC10\d\d/.test(head),'DWG');break
        case 'eps': {
          // Some EPS exports contain a binary preview before the PS section.
          const wrapped=view.getUint32(0)===0xc5d0d3c6
          const offset=wrapped?view.getUint32(4,true):0
          const length=wrapped?view.getUint32(8,true):b.length
          const ps=decode(b.subarray(offset,offset+160))
          verify((!wrapped||offset>=30)&&length>0&&offset+length<=b.length &&
            ps.startsWith('%!PS')&&ps.includes('EPSF'),'EPS section')
          break
        }
        case 'ai':verify(head.startsWith('%!PS')||head.startsWith('%PDF'),'AI header');break
        case 'lottie':verify(Array.isArray(JSON.parse(decode(b)).layers),'Lottie layers');break
        default:
          if(head.startsWith('PK'))zip()
          else if(/^\s*[{[]/.test(head))JSON.parse(decode(b))
          else verify(b.byteLength>64,'empty project')
      }
      await log('  verified',ext,b.byteLength)
    } catch(e) {
      await log('  export failure',ext,String(e).slice(0,140))
      failures.push(ext)
      if (error() || q('#studio-delivery[open]'))break
    }
  }
  check(!failures.length,'format check '+failures.join(', '))
}

