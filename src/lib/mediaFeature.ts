/** Emergency stop for the workspace and API. Account and role checks still apply. */
export function mediaWorkspaceAvailable() {
  return process.env.BISU_MEDIA_ENABLED === undefined || process.env.BISU_MEDIA_ENABLED === 'true';
}
