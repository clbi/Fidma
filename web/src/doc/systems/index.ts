/**
 * Design systems (S-01 to S-06): components, variants, auto layout,
 * constraints, styles, variables and libraries, on top of a FileDoc.
 */
import type { FileDoc } from '../file.ts'
import { InstanceLayer } from './instances.ts'

export interface Systems {
  instances: InstanceLayer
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
    systems = { instances }
    installed.set(file, systems)
  }
  return systems
}
