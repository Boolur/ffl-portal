/** Emergency stop for the workspace and API. This never enables general staff access. */
export function mediaWorkspaceAvailable() {
  return process.env.BISU_MEDIA_ENABLED === undefined || process.env.BISU_MEDIA_ENABLED === 'true';
}
