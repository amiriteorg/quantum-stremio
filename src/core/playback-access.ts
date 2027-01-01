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
