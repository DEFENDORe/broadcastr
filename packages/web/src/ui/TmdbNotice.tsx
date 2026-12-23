// Says that posters and details come from TMDB: its logo and its own words, as its terms of use (3) ask for. The logo
// is one of its approved ones, unchanged.

export const TmdbNotice = ({ className = '' }: { className?: string }) => (
  <p className={'muted small tmdb-notice ' + className}>
    <img src="tmdb.svg" alt="TMDB" width={92} height={12} />
    <span>
      This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
    </span>
  </p>
)
