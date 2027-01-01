// The one screen of the Android TV app: the broadcastr web client in a WebView, and the app's own
// "where is your server?" screen for when there isn't one yet.
//
// The web client is the whole app. This shell finds the server, shows the server's /tv.html full
// screen, and does what a page can't: the remote's buttons (handed to the page as words, so it
// can tell OK from holding OK), Back, keeping the screen on, and leaving. What it and the page say
// is the contract in packages/web/src/shell/shell.ts (Bridge.java).
package app.broadcastr.tv;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.SparseArray;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
  private static final String SERVER = "server";
  /** A server that didn't answer is asked again this often (ms) */
  private static final long ASK_AGAIN = 5000;

  /** The remote's buttons the page is told about, by the names in shell.ts. Others (digits, letters, the volume) go their usual way. */
  private static final SparseArray<String> REMOTE = new SparseArray<>();
  static {
    REMOTE.put(KeyEvent.KEYCODE_DPAD_UP, "up");
    REMOTE.put(KeyEvent.KEYCODE_DPAD_DOWN, "down");
    REMOTE.put(KeyEvent.KEYCODE_DPAD_LEFT, "left");
    REMOTE.put(KeyEvent.KEYCODE_DPAD_RIGHT, "right");
    REMOTE.put(KeyEvent.KEYCODE_DPAD_CENTER, "ok");
    REMOTE.put(KeyEvent.KEYCODE_ENTER, "ok");
    REMOTE.put(KeyEvent.KEYCODE_NUMPAD_ENTER, "ok");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, "playpause");
    REMOTE.put(KeyEvent.KEYCODE_HEADSETHOOK, "playpause");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_PLAY, "play");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_PAUSE, "pause");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_STOP, "stop");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_REWIND, "rewind");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD, "rewind");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, "fastforward");
    REMOTE.put(KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD, "fastforward");
    REMOTE.put(KeyEvent.KEYCODE_CHANNEL_UP, "channelup");
    REMOTE.put(KeyEvent.KEYCODE_CHANNEL_DOWN, "channeldown");
    REMOTE.put(KeyEvent.KEYCODE_LAST_CHANNEL, "lastchannel");
    REMOTE.put(KeyEvent.KEYCODE_INFO, "info");
    REMOTE.put(KeyEvent.KEYCODE_MENU, "menu");
  }

  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService work = Executors.newSingleThreadExecutor();

  private SharedPreferences saved;
  private WebView web;
  private Bridge bridge;
  /** The app's own player, behind the page */
  private Picture picture;
  /** The server on screen (an origin), once one has been shown */
  private String server;

  private View connect;
  private View busy;
  private TextView busyText;
  private TextView status;
  private LinearLayout found;
  private EditText address;
  private Button go;
  private Button again;
  /** Counts the checks and searches started, so an answer that comes after a newer one is ignored */
  private int asked;
  /** The server this app is for, while it doesn't answer: a TV is often on before its network is */
  private String waitingFor;
  /** What stood in the address box then: somebody who types something else isn't taken away from it */
  private String stood = "";
  private boolean inSight;

  @Override
  protected void onCreate (Bundle state) {
    super.onCreate(state);
    setContentView(R.layout.main);
    // From Android 16 (and on 13 to 15 where a TV turns it on) Back is no longer a key the app
    // sees: the system closes the app unless the app has said it wants Back. We always do: the
    // page decides, and only its "leave" closes the app. Where Back is still a key,
    // dispatchKeyEvent takes it first and this never runs.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
        OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
    }
    saved = getSharedPreferences("broadcastr", MODE_PRIVATE);
    connect = findViewById(R.id.connect);
    busy = findViewById(R.id.busy);
    busyText = findViewById(R.id.busy_text);
    status = findViewById(R.id.status);
    found = findViewById(R.id.found);
    address = findViewById(R.id.address);
    go = findViewById(R.id.go);
    again = findViewById(R.id.again);

    go.setOnClickListener((v) -> connectTo(address.getText().toString()));
    again.setOnClickListener((v) -> lookAround());
    address.setOnEditorActionListener((v, action, event) -> {
      if (action != EditorInfo.IME_ACTION_GO && action != EditorInfo.IME_ACTION_DONE) return false;
      connectTo(address.getText().toString());
      return true;
    });

    // Without a WebView that can do what the page needs there is nothing to show: say what to do
    try {
      web = new WebView(this);
    } catch (Exception e) {
      showConnect(getString(R.string.no_webview), false);
      return;
    }
    if (!Bridge.supported()) {
      showConnect(getString(R.string.old_webview), false);
      return;
    }
    ((FrameLayout) findViewById(R.id.page)).addView(web, new FrameLayout.LayoutParams(-1, -1));
    setUpPage();

    String last = saved.getString(SERVER, null);
    if (last != null) open(last);
    else showConnect(null, true);
  }

  private void setUpPage () {
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    web.setBackgroundColor(getColor(R.color.background));
    web.setFocusable(true);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    // Something chosen with the remote plays at once, sound and all
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setSupportZoom(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    // The server tells this app from a browser by it (Activity → Devices)
    s.setUserAgentString(s.getUserAgentString() + " BroadcastrApp/" + BuildConfig.VERSION_NAME);

    bridge = new Bridge(web, this::heard);
    picture = new Picture(this, findViewById(R.id.page), web, new Picture.Page() {
      @Override
      public void say (String word) { bridge.say(word); }

      @Override
      public String server () { return server; }
    });
    web.setWebViewClient(new WebViewClient() {
      // The server's pages only: a link to anywhere else goes nowhere (there is no browser to send it to)
      @Override
      public boolean shouldOverrideUrlLoading (WebView view, WebResourceRequest request) {
        return !Servers.sameOrigin(request.getUrl(), server);
      }

      @Override
      public void onPageStarted (WebView view, String url, Bitmap icon) {
        bridge.pageLeft();
        picture.release();
      }

      // The server couldn't be reached for the page itself. (Once the web client is running it
      // shows its own "can't reach the server" and tries again by itself.)
      @Override
      public void onReceivedError (WebView view, WebResourceRequest request, WebResourceError error) {
        if (!request.isForMainFrame() || server == null) return;
        int code = error.getErrorCode();
        boolean unreachable = code == ERROR_CONNECT || code == ERROR_HOST_LOOKUP || code == ERROR_TIMEOUT || code == ERROR_IO;
        if (!unreachable) return;
        String lost = server;
        // (the page is gone: the same server picked again has to be opened again, not just shown)
        server = null;
        if (address.getText().length() == 0) address.setText(Servers.shortName(lost));
        showConnect(getString(R.string.lost, Servers.shortName(lost)), true);
        waitFor(lost);
      }

      // The page's process was ended (a TV short of memory): start again rather than close
      @Override
      public boolean onRenderProcessGone (WebView view, RenderProcessGoneDetail detail) {
        recreate();
        return true;
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      // Not the grey "play" picture a WebView puts on a video before its first frame
      @Override
      public Bitmap getDefaultVideoPoster () {
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
      }
    });
  }

  // ---- The server

  /** Checks the address, then shows it, or says what is wrong */
  private void open (String origin) {
    int turn = ++asked;
    waitingFor = null;
    connect.setVisibility(View.GONE);
    busy.setVisibility(View.VISIBLE);
    busyText.setText(getString(R.string.connecting, Servers.shortName(origin)));
    work.execute(() -> {
      Servers.Problem problem = Servers.test(origin);
      main.post(() -> {
        if (turn != asked || isFinishing() || isDestroyed()) return;
        if (problem == null) show(origin);
        else {
          showConnect(getString(problem == Servers.Problem.NOT_BROADCASTR ? R.string.not_broadcastr : R.string.no_answer, Servers.shortName(origin)), true);
          if (problem == Servers.Problem.NO_ANSWER && origin.equals(saved.getString(SERVER, null))) waitFor(origin);
        }
      });
    });
  }

  /** Opens it by itself once it answers, unless somebody does something else meanwhile */
  private void waitFor (String origin) {
    waitingFor = origin;
    stood = address.getText().toString();
    status.append(" " + getString(R.string.by_itself));
    main.removeCallbacks(askAgain);
    main.postDelayed(askAgain, ASK_AGAIN);
  }

  private final Runnable askAgain = new Runnable() {
    @Override
    public void run () {
      String origin = waitingFor;
      if (origin == null || !inSight || work.isShutdown()) return;
      work.execute(() -> {
        boolean there = Servers.test(origin) == null;
        main.post(() -> {
          if (!origin.equals(waitingFor) || !inSight || isFinishing() || isDestroyed()) return;
          if (there && stood.equals(address.getText().toString())) open(origin);
          else main.postDelayed(this, ASK_AGAIN);
        });
      });
    }
  };

  private void connectTo (String typed) {
    if (bridge == null) return;
    String origin;
    try {
      origin = Servers.normalize(typed);
    } catch (IllegalArgumentException e) {
      status.setText(R.string.not_an_address);
      status.setTextColor(getColor(R.color.error));
      return;
    }
    open(origin);
  }

  /** The web client from this server, full screen */
  private void show (String origin) {
    saved.edit().putString(SERVER, origin).apply();
    if (!origin.equals(server)) {
      try {
        bridge.attach(origin, BuildConfig.VERSION_NAME);
      } catch (IllegalArgumentException e) {
        // An address the WebView won't take as an origin
        showConnect(getString(R.string.not_an_address), true);
        return;
      }
      server = origin;
      web.loadUrl(origin + "/tv.html");
    }
    busy.setVisibility(View.GONE);
    connect.setVisibility(View.GONE);
    web.requestFocus();
  }

  /**
   * "Where is your server?", saying why if something went wrong. `usable`: false when nothing can
   * be done here (no WebView that works): then it only says what to do about that.
   */
  private void showConnect (String problem, boolean usable) {
    ++asked;
    waitingFor = null;
    busy.setVisibility(View.GONE);
    connect.setVisibility(View.VISIBLE);
    status.setText(problem != null ? problem : getString(R.string.intro));
    status.setTextColor(getColor(problem != null ? R.color.error : R.color.muted));
    found.removeAllViews();
    if (!usable) {
      ((View) address.getParent()).setVisibility(View.GONE);
      again.setVisibility(View.GONE);
      return;
    }
    if (server != null && address.getText().length() == 0) address.setText(Servers.shortName(server));
    // (not on the address box: the TV's keyboard would come up before anything was chosen)
    again.requestFocus();
    lookAround();
  }

  private void lookAround () {
    int turn = ++asked;
    found.removeAllViews();
    TextView looking = note(getString(R.string.looking));
    found.addView(looking);
    work.execute(() -> {
      List<Servers.Found> servers = Servers.discover();
      main.post(() -> {
        if (turn != asked || isFinishing() || isDestroyed()) return;
        found.removeAllViews();
        if (servers.isEmpty()) {
          found.addView(note(getString(R.string.none_found)));
          address.requestFocus();
          return;
        }
        for (Servers.Found f : servers) {
          Button b = new Button(this, null, 0, R.style.Broadcastr_Button);
          // (a name is a stranger's word: only ever shown as text)
          b.setText(f.name + "  ·  " + Servers.shortName(f.url));
          b.setOnClickListener((v) -> open(f.url));
          LinearLayout.LayoutParams at = new LinearLayout.LayoutParams(-2, -2);
          at.topMargin = found.getChildCount() == 0 ? 0 : dp(12);
          found.addView(b, at);
        }
        // The first one found is most likely the one: the remote starts on it
        found.getChildAt(0).requestFocus();
      });
    });
  }

  private TextView note (String text) {
    TextView t = new TextView(this);
    t.setText(text);
    t.setTextColor(getColor(R.color.muted));
    t.setTextSize(18);
    return t;
  }

  private int dp (int n) {
    return Math.round(n * getResources().getDisplayMetrics().density);
  }

  // ---- What the page says

  private void heard (String word) {
    if (picture.heard(word)) return;
    switch (word) {
      case "chooseServer": showConnect(null, true); break;
      case "focus": web.requestFocus(); break;
      case "awake:on": getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); break;
      case "awake:off": getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); break;
      // Back had nothing left to close: to the TV's home screen, as Android TV's apps do
      case "leave": finish(); break;
      default: break;
    }
  }

  // ---- The remote

  @Override
  public boolean dispatchKeyEvent (KeyEvent e) {
    int code = e.getKeyCode();
    boolean down = e.getAction() == KeyEvent.ACTION_DOWN;
    boolean up = e.getAction() == KeyEvent.ACTION_UP;
    if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE || code == KeyEvent.KEYCODE_BUTTON_B) {
      // Acted on when let go of, as Android does; the press itself is ours too
      if (up && !e.isCanceled()) back();
      return true;
    }
    // The app's own screen, or a page that can't be told: Android's own way with every key
    if (connect.getVisibility() == View.VISIBLE || busy.getVisibility() == View.VISIBLE || bridge == null || !bridge.ready()) {
      return super.dispatchKeyEvent(e);
    }
    // A controller: the page reads it itself (input/gamepad.ts)
    if (fromController(e)) return super.dispatchKeyEvent(e);
    String name = REMOTE.get(code);
    if (name == null) return super.dispatchKeyEvent(e);
    // Only the first press and the letting go: the page times a held button itself
    if (down && e.getRepeatCount() == 0) bridge.say("key:" + name + ":down");
    else if (up) bridge.say("key:" + name + ":up");
    return true;
  }

  private static boolean fromController (KeyEvent e) {
    int source = e.getSource();
    return (source & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
      || (source & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK;
  }

  private void back () {
    if (connect.getVisibility() == View.VISIBLE || busy.getVisibility() == View.VISIBLE) {
      // Back from "where is your server?" returns to the server that was on screen, if there is one
      ++asked;
      waitingFor = null;
      if (server != null && bridge != null) {
        busy.setVisibility(View.GONE);
        connect.setVisibility(View.GONE);
        web.requestFocus();
      } else {
        finish();
      }
      return;
    }
    // The page decides what Back means (close a dialog, leave full screen, step out a pane, leave).
    // A page that isn't listening (not loaded yet, or not ours) can't, and mustn't trap anyone.
    if (bridge != null && bridge.ready()) bridge.say("back");
    else if (web != null && web.canGoBack()) web.goBack();
    else finish();
  }

  // ---- In front, or not

  @Override
  public void onWindowFocusChanged (boolean has) {
    super.onWindowFocusChanged(has);
    // Something of the system's own over the app has the remote (a WebView reads a controller all the same)
    if (bridge != null) bridge.say(has ? "here" : "away");
  }

  @Override
  protected void onStart () {
    super.onStart();
    inSight = true;
    if (waitingFor != null) main.post(askAgain);
    if (web != null) web.onResume();
  }

  @Override
  protected void onStop () {
    inSight = false;
    main.removeCallbacks(askAgain);
    // Out of sight (the Home button): nobody is watching, so the page stops what plays
    if (bridge != null) bridge.say("gone");
    if (picture != null) picture.release();
    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    if (web != null) web.onPause();
    super.onStop();
  }

  @Override
  protected void onDestroy () {
    work.shutdownNow();
    if (bridge != null) bridge.detach();
    if (picture != null) picture.release();
    if (web != null) {
      ((FrameLayout) findViewById(R.id.page)).removeView(web);
      web.destroy();
    }
    super.onDestroy();
  }
}
