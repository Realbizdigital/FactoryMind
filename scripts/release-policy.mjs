export function validateRelease({
  tag,
  version,
  lockVersion,
  lockRootVersion,
}) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag || ''))
    throw new Error('Release tags must use stable vMAJOR.MINOR.PATCH format.');
  if (
    tag !== 'v' + version ||
    version !== lockVersion ||
    version !== lockRootVersion
  )
    throw new Error('Release tag, package and lockfile versions must match.');
  return version;
}
