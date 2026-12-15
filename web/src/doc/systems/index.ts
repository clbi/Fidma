/**
 * Design systems (S-01 to S-06): components, variants, auto layout,
 * constraints, styles, variables and libraries, on top of a FileDoc.
 */
import type { FileDoc } from '../file.ts'
import { ConstraintLayer } from './constraints.ts'
import { InstanceLayer } from './instances.ts'
import { LayoutLayer } from './layout.ts'

export interface Systems {
  instances: InstanceLayer
  layout: LayoutLayer
  constraints: ConstraintLayer
}

const installed = new WeakMap<FileDoc, Systems>()

/**
 * Adds the design system layers to a file, once: after this, reading the
 * file shows instance content, and edits inside instances become overrides.
 */
export function installSystems(file: FileDoc): Systems {
  let systems = installed.get(file)
  if (!systems) {
    const instances = new InstanceLayer(file)
    file.addLayer(instances)
    // Constraints first: a resized frame moves its children, then layout runs.
    const constraints = new ConstraintLayer(file)
    file.addLayer(constraints)
    const layout = new LayoutLayer(file)
    file.addLayer(layout)
    systems = { instances, layout, constraints }
    installed.set(file, systems)
  }
  return systems
}
