import { isTrigger, type EditorEdge, type EditorGraph } from './graph';

const columnSpacing = 280;
const rowSpacing = 144;

/** Arrange a validated generated graph. Each node has at most one parent. */
export function layoutGeneratedGraph(graph: EditorGraph): EditorGraph {
  const trigger = graph.nodes.find(node => isTrigger(node.type));
  if (!trigger) return graph;

  const outgoing = new Map<string, EditorEdge[]>();
  for (const edge of graph.edges) {
    const siblings = outgoing.get(edge.source) ?? [];
    siblings.push(edge);
    outgoing.set(edge.source, siblings);
  }

  const positions = new Map<string, { x: number; y: number }>();
  let nextRow = 0;
  function place(id: string, depth: number): number {
    const children = outgoing.get(id) ?? [];
    // Assign contiguous rows to each subtree, with True above False regardless of edge order.
    const childRows = [...children].sort((a, b) =>
      Number(a.sourceHandle === 'false') - Number(b.sourceHandle === 'false'),
    ).map(edge => place(edge.target, depth + 1));
    const row = childRows.length
      ? (childRows[0] + childRows[childRows.length - 1]) / 2
      : nextRow++;
    positions.set(id, { x: depth * columnSpacing, y: row * rowSpacing });
    return row;
  }

  const originY = place(trigger.id, 0) * rowSpacing;
  return {
    ...graph,
    nodes: graph.nodes.map(node => {
      const position = positions.get(node.id);
      return position ? { ...node, position: { x: position.x, y: position.y - originY } } : node;
    }),
  };
}
