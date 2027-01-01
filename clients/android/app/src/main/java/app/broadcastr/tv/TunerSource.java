// Reads a live channel from the server's buffer for the app's own player (Picture.java). Each byte of a channel has its
// number there, so when the connection breaks it goes on at the very next one.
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
import java.net.HttpURLConnection;
import java.net.URL;

@OptIn(markerClass = UnstableApi.class)
final class TunerSource extends BaseDataSource {
  /** The server said no: the channel is over, or this profile may not see it */
  static final class Refused extends IOException {
    Refused (int code) { super("HTTP " + code); }
  }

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

  private final String address;
  private final String agent;
  private final Place place;
  private HttpURLConnection connection;
  private InputStream in;
  private boolean started;

  TunerSource (String address, String agent, Place place) {
    super(true);
    this.address = address;
    this.agent = agent;
    this.place = place;
  }

  @Override
  public long open (@NonNull DataSpec spec) throws IOException {
    transferInitializing(spec);
    long want = place.began + spec.position;
    connection = (HttpURLConnection) new URL(address + "&offset=" + want).openConnection();
    connection.setConnectTimeout(CONNECT);
    connection.setReadTimeout(SILENCE);
    connection.setUseCaches(false);
    // (the sign-in goes to the server and nowhere else)
    connection.setInstanceFollowRedirects(false);
    connection.setRequestProperty("User-Agent", agent);
    connection.setRequestProperty("Accept-Encoding", "identity");
    String cookie = CookieManager.getInstance().getCookie(address);
    if (cookie != null) connection.setRequestProperty("Cookie", cookie);
    place.opened(connection);
    int code = connection.getResponseCode();
    if (code >= 400 && code < 500) throw new Refused(code);
    if (code != 200) throw new IOException("HTTP " + code);
    in = connection.getInputStream();
    long from = want;
    try {
      from = Long.parseLong(String.valueOf(connection.getHeaderField("x-start-offset")));
    } catch (NumberFormatException e) {
      // (a server that doesn't say begins where it was asked to)
    }
    synchronized (place) {
      place.began += from - want;
      place.at = from;
    }
    started = true;
    transferStarted(spec);
    return C.LENGTH_UNSET;
  }

  @Override
  public int read (@NonNull byte[] into, int offset, int length) throws IOException {
    if (length == 0) return 0;
    int n = in.read(into, offset, length);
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
    if (connection != null) connection.disconnect();
    connection = null;
    in = null;
    if (started) { started = false; transferEnded(); }
  }
}
