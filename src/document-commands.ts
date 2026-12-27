import { commands, getNodeType, type RawCommands } from '@tiptap/core'
import { Fragment, type Node } from '@tiptap/pm/model'
import { CellSelection } from '@tiptap/pm/tables'

/** CellSelection.from/to describe only the head cell. Apply a single toggle decision
 * to all selected cells, without converting tables nested inside them to paragraphs. */
export const toggleCellLists: RawCommands['toggleList'] = (...args) => props => {
  const { tr, state, dispatch } = props
  const selection = tr.selection
  if (!(selection instanceof CellSelection)) return commands.toggleList(...args)(props)
  const list = getNodeType(args[0], state.schema)
  const item = getNodeType(args[1], state.schema)
  const isList = (node: Node) => node.type.name === 'orderedList' || node.type.name === 'bulletList'
  const cells: { cell: Node, pos: number }[] = []
  let remove = true
  selection.forEachCell((cell, pos) => {
    cells.push({ cell, pos })
    cell.forEach(node => {
      if ((node.type.name === 'paragraph' || isList(node)) && node.type !== list) remove = false
    })
  })

  const changes: { pos: number, size: number, content: Fragment }[] = []
  for (const { cell, pos } of cells) {
    const blocks: Node[] = []
    let pending: Node[] = []
    const flush = () => {
      if (pending.length) blocks.push(list.create(args[3], pending))
      pending = []
    }
    cell.forEach(node => {
      if (node.type.name === 'paragraph') {
        pending.push(item.create(null, node))
        return
      }
      flush()
      if (remove && node.type === list) {
        node.forEach(child => child.forEach(block => blocks.push(block)))
      } else if (isList(node) && node.type !== list && list.validContent(node.content)) {
        blocks.push(list.create(args[3], node.content, node.marks))
      } else {
        blocks.push(node)
      }
    })
    flush()
    const content = Fragment.from(blocks)
    if (!cell.type.validContent(content)) return false
    if (!cell.content.eq(content)) changes.push({ pos: pos + 1, size: cell.content.size, content })
  }
  if (dispatch && changes.length) {
    const start = tr.steps.length
    // Later cells first so earlier positions remain valid. Map the anchor and
    // head through this command only, even in an existing transaction chain.
    for (const { pos, size, content } of changes.sort((a, b) => b.pos - a.pos)) {
      tr.replaceWith(pos, pos + size, content)
    }
    tr.setSelection(selection.map(tr.doc, tr.mapping.slice(start)))
  }
  return !!changes.length
}

/** A mark can start before the selection. Update its intersection with each
 * range only, and preserve each run's own style and original OOXML. */
export const updateRangeAttributes: RawCommands['updateAttributes'] = (type, attrs) => props => {
  const { tr, dispatch } = props
  const mark = tr.doc.type.schema.marks[typeof type === 'string' ? type : type.name]
  if (!mark || tr.selection.empty) return commands.updateAttributes(type, attrs)(props)
  let found = false
  for (const { $from, $to } of tr.selection.ranges) {
    tr.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (!node.isInline) return
      const match = mark.isInSet(node.marks)
      if (!match) return
      found = true
      if (dispatch) tr.addMark(Math.max($from.pos, pos), Math.min($to.pos, pos + node.nodeSize),
        mark.create({ ...match.attrs, ...attrs }))
    })
  }
  return found
}
