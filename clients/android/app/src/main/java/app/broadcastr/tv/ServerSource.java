// Reads from the server for the app's own player (Picture.java). Each byte of a channel has its number in the server's
// buffer, and a file has its bytes: when the connection breaks it goes on at the very next one. What the server makes
// on the way (a film it converts, a programme from an archive) comes once, from its beginning.
package app.broadcastr.tv;

import android.net.Uri;
import android.webkit.CookieManager;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSpec;

import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.net.URL;

@OptIn(markerClass = UnstableApi.class)
final class ServerSource extends BaseDataSource {
  /** The server said no: the channel is over, or this profile may not see it */
  static final class Refused extends IOException {
    final int code;
    Refused (int code) { super("HTTP " + code); this.code = code; }
  }

  /** How a place in it is asked for */
  enum By { NUMBER, RANGE, NOTHING }

  /** How far it has got, and the way to stop it from outside */
  static final class Place {
    /** The byte it began at, and what fell out of the server's buffer on the way */
    private long began;
    private long at;
    private HttpURLConnection open;
    private boolean over;

    Place (long offset) { began = at = offset; }

    synchronized long at () { return at; }

    /** Hangs up, whatever it is waiting for. (Not on the app's own thread, which may not touch the network.) */
    void cut () {
      HttpURLConnection was;
      synchronized (this) {
        over = true;
        was = open;
        open = null;
      }
      if (was != null) new Thread(was::disconnect, "hang up").start();
    }

    private synchronized void opened (HttpURLConnection connection) throws IOException {
      if (over) { connection.disconnect(); throw new IOException("no longer wanted"); }
      open = connection;
    }
  }

  private static final int CONNECT = 8000;
  /** A channel that sends nothing for so long (ms) is asked again: the connection may be dead without a word */
  private static final int SILENCE = 15_000;
  /** …and one the server has to make first, or wait for a provider with (ms): it says itself when it gives up */
  private static final int SILENCE_MADE = 120_000;
  /** A recording that is still being made: is there more by now? (ms) */
  private static final int MORE = 1000;

  private final String address;
  private final String agent;
  private final Place place;
  private final By by;
  private HttpURLConnection connection;
  private InputStream in;
  private boolean started;
  /** It is still being made, and the server sent what there was when it was asked */
  private boolean growing;

  ServerSource (String address, String agent, Place place, By by) {
    super(true);
    this.address = address;
    this.agent = agent;
    this.place = place;
    this.by = by;
  }

  @Override
  public long open (@NonNull DataSpec spec) throws IOException {
    transferInitializing(spec);
    // (what comes once can't be gone on with)
    if (by == By.NOTHING && spec.position > 0) throw new IOException("broke off");
    long want = place.began + spec.position;
    long length = ask(want);
    long from = want;
    if (by == By.NUMBER) {
      try {
        from = Long.parseLong(String.valueOf(connection.getHeaderField("x-start-offset")));
      } catch (NumberFormatException e) {
        // (a server that doesn't say begins where it was asked to)
      }
    }
    synchronized (place) {
      place.began += from - want;
      place.at = from;
    }
    started = true;
    transferStarted(spec);
    return by != By.RANGE || growing ? C.LENGTH_UNSET : length;
  }

  /** Asks for it from this byte on: how much comes, if that is said */
  private long ask (long want) throws IOException {
    connection = (HttpURLConnection) new URL(by == By.NUMBER ? address + "&offset=" + want : address).openConnection();
    connection.setConnectTimeout(CONNECT);
    connection.setReadTimeout(by == By.NOTHING ? SILENCE_MADE : SILENCE);
    connection.setUseCaches(false);
    // (the sign-in goes to the server and nowhere else)
    connection.setInstanceFollowRedirects(false);
    connection.setRequestProperty("User-Agent", agent);
    connection.setRequestProperty("Accept-Encoding", "identity");
    if (by == By.RANGE) connection.setRequestProperty("Range", "bytes=" + want + "-");
    String cookie = CookieManager.getInstance().getCookie(address);
    if (cookie != null) connection.setRequestProperty("Cookie", cookie);
    place.opened(connection);
    int code = connection.getResponseCode();
    growing = "1".equals(connection.getHeaderField("x-growing"));
    // (exactly at its end: there is nothing more, or not yet)
    if (code == 416 && by == By.RANGE) { in = null; return 0; }
    if (code >= 400) {
      // (a channel is asked for again when the server is busy for a moment; of anything else the page asks it why)
      if (code < 500 || by != By.NUMBER) throw new Refused(code);
      throw new IOException("HTTP " + code);
    }
    if (code != (by == By.RANGE ? 206 : 200)) throw new IOException("HTTP " + code);
    in = connection.getInputStream();
    return connection.getContentLengthLong();
  }

  @Override
  public int read (@NonNull byte[] into, int offset, int length) throws IOException {
    if (length == 0) return 0;
    int n = in == null ? -1 : in.read(into, offset, length);
    while (n < 0 && growing) {
      hangUp();
      try {
        Thread.sleep(MORE);
      } catch (InterruptedException e) {
        throw new InterruptedIOException();
      }
      ask(place.at());
      if (in != null) n = in.read(into, offset, length);
    }
    if (n < 0) return C.RESULT_END_OF_INPUT;
    synchronized (place) { place.at += n; }
    bytesTransferred(n);
    return n;
  }

  @Override
  public Uri getUri () {
    return connection == null ? null : Uri.parse(address);
  }

  @Override
  public void close () {
    hangUp();
    if (started) { started = false; transferEnded(); }
  }

  private void hangUp () {
    if (connection != null) connection.disconnect();
    connection = null;
    in = null;
  }
}
