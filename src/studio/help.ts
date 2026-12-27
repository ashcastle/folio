import {label,language} from '../ui-language';
import {tools,type Tool} from './catalog';

const help:Record<Tool,[string,string]>={
  word:['Track changes, review styles and save a copy.','Review paragraph styles and page layout. Preview complex documents before saving.'],
  grid:['Select a range to make a pivot table or chart.','Open a CSV or workbook to sort and analyze data. CSV and TSV exports include only values from the current sheet.'],
  deck:['Change the slide master to update several slides at once.','Edit slides, masters and speaker notes, then export your presentation.'],
  pdf:['Open the original, then the revision. Choose Compare text.','Compare two files from the revised document. Folio annotates text differences in a new PDF. Check scans and images separately.'],
  photo:['V  Move   ·   B  Brush   ·   T  Type   ·   Edit → Free transform','Save a layered project to continue editing. Choose Export for PSD, PNG or JPEG.'],
  film:['Space  Play   ·   I  In   ·   O  Out   ·   C  Cut   ·   V  Select','Drag source clips to the timeline to create a sequence, then choose Export. FCPROJ stores edits. Choose Include sources to take the media with you.'],
  solid:['Sketch → Dimension → Extrude   ·   Wheel  Zoom   ·   Esc  Finish tool','Draw a closed profile on a plane and extrude it. Save the dimensions and design history as SC. Export a mesh for printing or an exchange file.'],
  cad:['L  Line   ·   C  Circle   ·   TR  Trim   ·   Esc  Cancel   ·   Shift + wheel  Pan','Type LINE, CIRCLE or OFFSET in the command line below. Save as DXF to exchange drawings.'],
  texture:['Open a mesh, choose a material and paint.','Use a model with UVs. For external textures, a GLB containing both the mesh and images travels well.'],
  effect:['Create a composition, add layers and set keyframes.','Set the size and duration under Composition. Save the project as ECPROJ and keep the source media alongside it.'],
  sound:['Space  Play or pause   ·   Select a range and adjust the mix.','Import audio and drag it onto a track. Save your editing session and the final mix separately.'],
  light:['Select a photo to adjust its exposure and color.','Keeping a project saves the originals and edits together. Export finished photos or the adjustment settings as XMP.'],
  vector:['Pen  Draw paths   ·   Direct selection  Edit anchors','Draw icons and logos, then export an SVG. Keep an editable copy in the project library.'],
  fig:['Create frames, position elements and link screens.','Edit frames, components and auto layout. Export designs as images or PDF.'],
  design:['Place text frames and images on the page.','Lay out a brochure or booklet and export the pages as PDF, EPUB or PPTX.'],
  ani:['Extend the timeline and add keyframes.','Animate objects in a scene. PNG and SVG save a single frame. GIF and APNG save the animation.'],
  material:['Connect nodes and name the outputs.','Build a procedural material. Send an MCMAT to 3D painting or export a ZIP of the material maps.'],
};

export function toolHelp(id:Tool){
  const tool=tools[id];
  if(language()==='ko')return tool;
  const [tip,info]=help[id];
  return {...tool,title:label(tool.title),tag:label(tool.tag),tip,info};
}
