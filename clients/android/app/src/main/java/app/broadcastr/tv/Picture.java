// The app's own player: plays channels, films and recordings behind the page, which is seen through where the picture is. A WebView
// unpacks a video in the page and draws it as one more part of that, which is more than a small stick can do besides
// a guide; here the TV's own video chip draws it, and nothing of it passes through the page.
//
// The page is in charge of everything: what plays, when, and where. What the two say is in packages/web/src/shell/shell.ts
// (OwnPlayer); the page's side is packages/web/src/player/ownVideo.ts.
package app.broadcastr.tv;

import android.content.Context;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.view.SurfaceView;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.text.Cue;
import androidx.media3.common.text.CueGroup;
import androidx.media3.common.util.TimestampAdjuster;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.Extractor;
import androidx.media3.extractor.ExtractorsFactory;
import androidx.media3.extractor.text.SubtitleParser;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.extractor.ts.TsExtractor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

@OptIn(markerClass = UnstableApi.class)
final class Picture implements Player.Listener {
  interface Page {
    /** A word for the page */
    void say (String word);
    /** The server on screen, as an origin: nothing is fetched from anywhere else */
    String server ();
  }

  private static final String WORD = "video:";
  /** The only things it opens, all on the server: a channel's buffer, a film, a recording, a programme from an archive */
  private static final String CHANNELS = "/api/tuners/";
  private static final String[] OPENS = { CHANNELS, "/api/vod/", "/api/recordings/", "/api/proxy?", "/api/proxy/converted?" };
  /** The page is told how it goes this often (ms), and at first, when every moment counts, more often */
  private static final long EVERY = 250;
  private static final long EVERY_AT_FIRST = 50;
  /** So much is kept in hand (ms), and no more than so much memory (bytes): a small stick has 1 GB for everything */
  private static final int IN_HAND = 20_000;
  private static final int MEMORY = 24 * 1024 * 1024;
  /** …and of a film, which nobody else keeps for it. More where there is plenty (from so many MB on): 4K takes a lot */
  private static final int FILM_IN_HAND = 40_000;
  private static final int FILM_MEMORY = 72 * 1024 * 1024;
  private static final long PLENTY = 2500;
  /** A network that is gone is asked again this many times, a little later each time up to this (ms) */
  private static final int GOES = 24;
  private static final int FILM_GOES = 8;
  private static final int LATEST = 2000;
  /** What the page counts places in */
  private static final float PARTS = 10_000f;

  private final Context context;
  private final FrameLayout holder;
  private final WebView web;
  private final Page page;
  private final Handler main = new Handler(Looper.getMainLooper());

  private ExoPlayer player;
  /** What it was made for: a film is kept in hand in another way than a channel */
  private boolean forFilms;
  private ServerSource.Place reading;
  /** A film's: which of its sound tracks, of how many; and the last jump the page asked for */
  private int sound;
  private int sounds;
  private boolean soundChosen;
  private long sought;
  private long id = -1;
  private boolean firstDrawn;
  private boolean toldFirst;
  private String caption = "";

  /** Black round the picture, where it isn't as wide as its place */
  private View black;
  /** The picture, behind the page; and in front of it, for the small one in the corner */
  private SurfaceView behind;
  private SurfaceView front;
  private SurfaceView on;

  Picture (Context context, FrameLayout holder, WebView web, Page page) {
    this.context = context;
    this.holder = holder;
    this.web = web;
    this.page = page;
  }

  /** True: it was for the player */
  boolean heard (String said) {
    if (!said.startsWith(WORD)) return false;
    try {
      act(new JSONObject(said.substring(WORD.length())));
    } catch (JSONException | RuntimeException e) {
      fail(String.valueOf(e), true);
    }
    return true;
  }

  private void act (JSONObject word) throws JSONException {
    String what = word.getString("do");
    if (what.equals("open")) { open(word); return; }
    if (what.equals("behind")) { paint(word.optString("colour")); return; }
    if (what.equals("place")) { place(word); return; }
    // (what is said of one that is no longer open)
    if (player == null || word.getLong("id") != id) return;
    switch (what) {
      case "play": player.play(); break;
      case "pause": player.pause(); break;
      case "volume": player.setVolume((float) word.getDouble("to")); break;
      case "rate": {
        float rate = (float) word.getDouble("to");
        // (a little slower, to get something in hand: kept at its pitch, such sound is cut up, and that is heard)
        player.setPlaybackParameters(new PlaybackParameters(rate, Math.abs(rate - 1) < 0.1f ? rate : 1f));
        break;
      }
      case "seek":
        sought = word.getLong("n");
        player.seekTo(Math.max(0, Math.round(word.getDouble("to") * 1000)));
        look.run();
        break;
      case "close": close(); break;
      default: break;
    }
  }

  private void open (JSONObject word) throws JSONException {
    String path = word.getString("path");
    String server = page.server();
    // (first of all: what goes wrong from here on is said of this one)
    cut();
    id = word.getLong("id");
    if (server == null || !opens(path)) throw new IllegalArgumentException("not for this player");
    boolean film = word.optBoolean("film");
    if (player != null && forFilms != film) letGo();
    if (player == null) make(film);
    firstDrawn = toldFirst = soundChosen = false;
    caption = "";
    sound = word.optInt("sound");
    sounds = word.optInt("sounds");
    sought = 0;
    web.setBackgroundColor(Color.TRANSPARENT);
    ServerSource.Place place = reading = new ServerSource.Place(word.optLong("offset"));
    String address = server + path;
    String agent = web.getSettings().getUserAgentString();
    ServerSource.By by = path.startsWith(CHANNELS) ? ServerSource.By.NUMBER
      : path.split("\\?", 2)[0].endsWith("/file") ? ServerSource.By.RANGE : ServerSource.By.NOTHING;
    ExtractorsFactory readers = film ? films() : Picture::readers;
    player.setPlayWhenReady(false);
    player.setMediaSource(new ProgressiveMediaSource.Factory(() -> new ServerSource(address, agent, place, by), readers)
      .setLoadErrorHandlingPolicy(new Patience(!film ? GOES : by == ServerSource.By.RANGE ? FILM_GOES : 0))
      .createMediaSource(MediaItem.fromUri(address)), Math.round(word.optDouble("start", 0) * 1000));
    player.prepare();
    main.removeCallbacks(look);
    main.post(look);
  }

  private static boolean opens (String path) {
    if (path.contains("..") || path.contains("\\") || path.contains("#")) return false;
    for (String start : OPENS) if (path.startsWith(start)) return true;
    return false;
  }

  private static ExtractorsFactory films () {
    return new DefaultExtractorsFactory().setTsExtractorFlags(
      DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES | DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS);
  }

  /** MPEG-TS and nothing else. Many providers' channels have few full keyframes, and captions they don't announce. */
  private static Extractor[] readers () {
    Format captions = new Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_CEA608).setAccessibilityChannel(1).build();
    int flags = DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES | DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS
      | DefaultTsPayloadReaderFactory.FLAG_OVERRIDE_CAPTION_DESCRIPTORS;
    return new Extractor[] {
      new TsExtractor(TsExtractor.MODE_SINGLE_PMT, TsExtractor.FLAG_EMIT_RAW_SUBTITLE_DATA, SubtitleParser.Factory.UNSUPPORTED,
        new TimestampAdjuster(0), new DefaultTsPayloadReaderFactory(flags, Collections.singletonList(captions)),
        TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES),
    };
  }

  private void make (boolean film) {
    forFilms = film;
    boolean plenty = Bridge.memory(context) >= PLENTY;
    player = new ExoPlayer.Builder(context)
      // (a chip that won't take a picture after all: the processor has a go at it)
      .setRenderersFactory(new DefaultRenderersFactory(context).setEnableDecoderFallback(true))
      .setLoadControl(new DefaultLoadControl.Builder()
        // (when a channel has enough in hand to begin is the page's to say: it begins as soon as it is told)
        .setBufferDurationsMs(film ? FILM_IN_HAND : IN_HAND, film ? FILM_IN_HAND : IN_HAND, film ? 400 : 100, film ? 1500 : 100)
        .setTargetBufferBytes(film && plenty ? FILM_MEMORY : MEMORY)
        .setPrioritizeTimeOverSizeThresholds(false)
        .build())
      .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), false)
      .build();
    player.addListener(this);
    player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setSelectUndeterminedTextLanguage(true)
      // (the page draws a film's subtitles itself, as it is set to)
      .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, film).build());
    if (black != null) return;
    black = new View(context);
    black.setBackgroundColor(Color.BLACK);
    behind = surface(false);
    front = surface(true);
    holder.addView(black, 0, hidden());
    holder.addView(behind, 1, hidden());
    holder.addView(front, hidden());
  }

  private SurfaceView surface (boolean over) {
    SurfaceView view = new SurfaceView(context);
    view.setZOrderOnTop(over);
    view.setFocusable(false);
    view.setVisibility(View.GONE);
    return view;
  }

  private static FrameLayout.LayoutParams hidden () {
    return new FrameLayout.LayoutParams(0, 0);
  }

  // ---- Where it is

  private void paint (String colour) {
    try {
      holder.setBackgroundColor(Color.parseColor(colour));
    } catch (IllegalArgumentException e) {
      // (a colour said another way: the app's own stays)
    }
  }

  private void place (JSONObject word) {
    if (player == null) return;
    JSONArray box = word.optJSONArray("box");
    JSONArray picture = word.optJSONArray("picture");
    SurfaceView now = box == null || picture == null ? null : word.optBoolean("front") ? front : behind;
    if (now != on) {
      if (now != null) player.setVideoSurfaceView(now);
      else player.clearVideoSurface();
      if (on != null) on.setVisibility(View.GONE);
      on = now;
    }
    if (now == null) { black.setVisibility(View.GONE); return; }
    put(black, box);
    put(now, picture);
  }

  private void put (View view, JSONArray at) {
    int x = part(at, 0, web.getWidth()), y = part(at, 1, web.getHeight());
    FrameLayout.LayoutParams to = new FrameLayout.LayoutParams(part(at, 2, web.getWidth()), part(at, 3, web.getHeight()));
    to.leftMargin = x;
    to.topMargin = y;
    view.setLayoutParams(to);
    view.setVisibility(View.VISIBLE);
  }

  private static int part (JSONArray at, int i, int of) {
    return Math.round(at.optInt(i) / PARTS * of);
  }

  // ---- How it goes

  private final Runnable look = new Runnable() {
    @Override
    public void run () {
      main.removeCallbacks(this);
      if (player == null || id < 0) return;
      tell();
      main.postDelayed(this, toldFirst ? EVERY : EVERY_AT_FIRST);
    }
  };

  private void tell () {
    int state = player.getPlaybackState();
    // (it stopped with an error, which has been said)
    if (state == Player.STATE_IDLE) return;
    VideoSize size = player.getVideoSize();
    DecoderCounters drawn = player.getVideoDecoderCounters();
    if (drawn != null) drawn.ensureUpdated();
    JSONObject word = new JSONObject();
    try {
      word.put("id", id);
      word.put("stage", state == Player.STATE_READY ? "ready" : state == Player.STATE_ENDED ? "ended" : "buffering");
      word.put("time", player.getCurrentPosition() / 1000.0);
      word.put("ahead", Math.max(0, player.getTotalBufferedDuration()) / 1000.0);
      word.put("at", reading.at());
      word.put("w", Math.round(size.width * size.pixelWidthHeightRatio));
      word.put("h", size.height);
      word.put("shown", drawn == null ? 0 : drawn.renderedOutputBufferCount);
      word.put("lost", drawn == null ? 0 : drawn.droppedBufferCount);
      word.put("first", firstDrawn && !toldFirst);
      if (forFilms) {
        long whole = player.getDuration();
        word.put("sought", sought).put("whole", whole == C.TIME_UNSET ? 0 : whole / 1000.0).put("seeks", player.isCurrentMediaItemSeekable());
      }
    } catch (JSONException e) {
      return;
    }
    toldFirst = firstDrawn;
    page.say(WORD + word);
  }

  @Override
  public void onPlaybackStateChanged (int state) {
    look.run();
  }

  @Override
  public void onRenderedFirstFrame () {
    firstDrawn = true;
    look.run();
  }

  /** The sound track the page said, and not the one the player would have taken */
  @Override
  public void onTracksChanged (@NonNull Tracks tracks) {
    if (!forFilms || soundChosen || tracks.isEmpty()) return;
    soundChosen = true;
    List<Tracks.Group> found = new ArrayList<>();
    for (Tracks.Group group : tracks.getGroups()) if (group.getType() == C.TRACK_TYPE_AUDIO) found.add(group);
    TrackSelectionParameters.Builder to = player.getTrackSelectionParameters().buildUpon().clearOverridesOfType(C.TRACK_TYPE_AUDIO);
    // (one it doesn't know isn't in its list, and then the numbers are others: the first of them is still the first)
    if (found.size() == sounds && sound < sounds) to.setOverrideForType(new TrackSelectionOverride(found.get(sound).getMediaTrackGroup(), 0));
    else if (sound > 0) { fail("has " + found.size() + " sound tracks of " + sounds, true); return; }
    player.setTrackSelectionParameters(to.build());
  }

  @Override
  public void onCues (@NonNull CueGroup group) {
    StringBuilder text = new StringBuilder();
    for (Cue cue : group.cues) if (cue.text != null) text.append(text.length() == 0 ? "" : "\n").append(cue.text);
    String says = text.toString();
    if (says.equals(caption) || id < 0) return;
    caption = says;
    try {
      page.say(WORD + new JSONObject().put("id", id).put("caption", says));
    } catch (JSONException e) {
      // (nothing in it can fail)
    }
  }

  @Override
  public void onPlayerError (PlaybackException e) {
    Throwable why = e.getCause();
    int status = why instanceof ServerSource.Refused ? ((ServerSource.Refused) why).code : 0;
    fail(e.getErrorCodeName() + (why == null ? "" : ": " + why), e.errorCode < 2000 || (e.errorCode >= 3000 && e.errorCode < 6000), status);
  }

  /** `format`: it can't play this, and trying again won't help; otherwise it was the way here */
  private void fail (String what, boolean format) {
    fail(what, format, 0);
  }

  /** `status`: what the server answered, if it said no */
  private void fail (String what, boolean format, int status) {
    try {
      page.say(WORD + new JSONObject().put("id", id).put("error", what).put("format", format).put("status", status));
    } catch (JSONException e) {
      // (nothing in it can fail)
    }
  }

  // ---- The end of it

  /** Lets go of the server's stream now, not when something next comes of it: a provider's are few */
  private void cut () {
    ServerSource.Place was = reading;
    reading = null;
    if (was != null) was.cut();
  }

  private void close () {
    cut();
    id = -1;
    main.removeCallbacks(look);
    if (player != null) player.stop();
  }

  /** The page has gone, or nobody is watching: everything is let go of, the video chip too (there may be only one) */
  void release () {
    close();
    letGo();
    if (black == null) return;
    for (View view : new View[] { black, behind, front }) view.setVisibility(View.GONE);
  }

  private void letGo () {
    if (player != null) player.release();
    player = null;
    if (on != null) on.setVisibility(View.GONE);
    on = null;
  }

  /** A network that was gone for a moment is asked again; a server that said no isn't */
  private static final class Patience extends DefaultLoadErrorHandlingPolicy {
    private final int goes;
    Patience (int goes) { this.goes = goes; }

    @Override
    public long getRetryDelayMsFor (@NonNull LoadErrorInfo info) {
      return info.exception instanceof ServerSource.Refused ? C.TIME_UNSET : Math.min(LATEST, 250L * info.errorCount);
    }

    @Override
    public int getMinimumLoadableRetryCount (int type) {
      return goes;
    }
  }
}
