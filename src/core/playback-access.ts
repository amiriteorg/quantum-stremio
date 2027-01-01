/** Only locally authored messages may reach a playback client. */
export class PlaybackAccessError extends Error {
  constructor(readonly service: "torbox" | "filejoker") {
    super(
      service === "torbox"
        ? "TorBox: key rejected or expired (HTTP 401). Invalid API key in the installed addon. Check the key in Configure and update the addon in Stremio."
        : "FileJoker requires a CAPTCHA. Sign in on FileJoker, then update the session in Configure or choose another source.",
    );
  }
}

/** Public, locally authored guidance for an unavailable TorBox Usenet request. */
export class UsenetPlaybackError extends Error {
  constructor(
    readonly status: 403 | 409 | 422 | 429,
    readonly retryAfterSeconds?: number,
  ) {
    super(
      status === 403
        ? "TorBox denied this Usenet request. Check Usenet access or choose another stream."
        : status === 429
          ? "TorBox has limited Usenet requests. Choose another stream or retry later."
          : status === 422
            ? "TorBox could not prepare a playable video from this NZB. Choose another stream."
            : "TorBox is still preparing this NZB. Retry the same stream shortly.",
    );
  }
}
