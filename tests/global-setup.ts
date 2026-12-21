// @ts-expect-error plain ESM script without types
import { makeFixtures } from '../scripts/make-fixtures.mjs'
export default function setup() { (makeFixtures as () => string)() }
