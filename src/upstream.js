export const name = 'infocus-upstream'
export const inject = ['fs']

export function apply(ctx) {
  ctx.provide('infocusUpstream', { files: ctx.get('fs') })
}
