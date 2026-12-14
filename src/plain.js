import { stripVTControlCharacters } from 'node:util'

export function clean(text) {
  return stripVTControlCharacters(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
}
