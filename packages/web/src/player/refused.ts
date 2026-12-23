// What to say when a stream can't be had: the server passes on what the provider answered, which is a number.

/** `archive`: it was asked of the provider's catch-up, not a channel that is on now */
export function refusedInWords (status: number | undefined, archive: boolean): string {
  const what = archive ? 'this programme' : 'this channel'
  switch (status) {
    case 404: case 410:
      return archive
        ? "Your provider's catch-up doesn't have this programme. Another channel that showed it may."
        : "Your provider doesn't have this channel right now. Try another stream of it, or again later."
    case 409: case 429: case 458: case 509:
      return 'All the streams your provider allows are in use. Stop what is playing or recording somewhere else, '
        + 'or try again in a minute.'
    case 401: case 403:
      return `Your provider refused ${what}. It may not be part of your plan, or your account may have expired.`
    case undefined:
      return 'The connection was lost. Try again.'
  }
  return status >= 500
    ? `Your provider has a problem sending ${what}. Try again later.`
    : `Your provider refused ${what}. Try again in a minute, or another channel.`
}
