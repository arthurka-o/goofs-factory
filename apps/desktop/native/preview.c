// One ephemeral WPE session. fd 0 is a private SOCK_SEQPACKET pair, never a
// public listener.
#include <glib-unix.h>
#include <linux/dma-buf.h>
#include <stdint.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <wpe/headless/wpe-headless.h>
#include <wpe/webkit.h>

#define RESIZE_MAGIC 0x57504552u
#define READY_MAGIC 0x57504548u

static WPEDisplay *backend;
static WPEToplevel *toplevel;
static WPEView *view;
typedef struct {
  WPEBuffer *buffer;
  gboolean presented, read;
} Frame;
static Frame held[8];
static char url[1024];
static const char *health;

// Rune may discard a frame before the WPE pacing timer fires.
static void release_if_done(Frame *frame) {
  if (frame->presented && frame->read) {
    wpe_view_buffer_released(view, frame->buffer);
    g_clear_object(&frame->buffer);
  }
}

static gboolean handle_control(gint fd, GIOCondition condition, gpointer data) {
  uint32_t message[4];
  ssize_t size = recv(fd, message, sizeof message, MSG_TRUNC);
  if (size == (ssize_t)sizeof(uint32_t)) {
    uint32_t slot = message[0];
    if (slot >= G_N_ELEMENTS(held) || !held[slot].buffer || held[slot].read)
      _exit(0);
    held[slot].read = TRUE;
    release_if_done(&held[slot]);
    return G_SOURCE_CONTINUE;
  }
  if (size == (ssize_t)sizeof message && message[0] == RESIZE_MAGIC) {
    float scale;
    memcpy(&scale, &message[3], sizeof scale);
    if (!message[1] || !message[2] || message[1] > 2048 || message[2] > 2048 ||
        !(scale >= 0.25f && scale <= 4.0f) || message[1] * scale > 4096 ||
        message[2] * scale > 4096)
      _exit(2);
    wpe_toplevel_scale_changed(toplevel, scale);
    wpe_toplevel_resize(toplevel, (int)message[1], (int)message[2]);
    return G_SOURCE_CONTINUE;
  }
  _exit(0);
}

static gboolean presented(gpointer data) {
  Frame *frame = data;
  wpe_view_buffer_rendered(view, frame->buffer);
  frame->presented = TRUE;
  release_if_done(frame);
  return G_SOURCE_REMOVE;
}

static gboolean render(WPEView *v, WPEBuffer *buffer,
                       const WPERectangle *damage, guint count,
                       GError **error) {
  if (!WPE_IS_BUFFER_DMA_BUF(buffer))
    _exit(2);
  WPEBufferDMABuf *buf = WPE_BUFFER_DMA_BUF(buffer);
  unsigned slot = 0;
  while (slot < G_N_ELEMENTS(held) && held[slot].buffer)
    slot++;
  unsigned n = wpe_buffer_dma_buf_get_n_planes(buf);
  if (!n || n > 4 || slot == G_N_ELEMENTS(held))
    _exit(2);
  uint64_t modifier = wpe_buffer_dma_buf_get_modifier(buf);
  uint32_t packet[15] = {slot,
                         wpe_buffer_get_width(buffer),
                         wpe_buffer_get_height(buffer),
                         wpe_buffer_dma_buf_get_format(buf),
                         modifier,
                         modifier >> 32,
                         n};
  int fds[5];
  for (unsigned i = 0; i < n; ++i) {
    packet[7 + i * 2] = wpe_buffer_dma_buf_get_offset(buf, i);
    packet[8 + i * 2] = wpe_buffer_dma_buf_get_stride(buf, i);
    fds[i] = wpe_buffer_dma_buf_get_fd(buf, i);
  }
  int fence = wpe_buffer_take_rendering_fence(buffer);
  if (fence < 0) {
    struct dma_buf_export_sync_file sync = {.flags = DMA_BUF_SYNC_READ};
    if (ioctl(fds[0], DMA_BUF_IOCTL_EXPORT_SYNC_FILE, &sync) < 0)
      _exit(2);
    fence = sync.fd;
  }
  fds[n] = fence;
  size_t len = sizeof(int) * (n + 1);
  union {
    struct cmsghdr align;
    char bytes[CMSG_SPACE(sizeof fds)];
  } control = {0};
  struct iovec vec = {packet, sizeof packet};
  struct msghdr msg = {.msg_iov = &vec,
                       .msg_iovlen = 1,
                       .msg_control = control.bytes,
                       .msg_controllen = CMSG_SPACE(len)};
  struct cmsghdr *header = CMSG_FIRSTHDR(&msg);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN(len);
  memcpy(CMSG_DATA(header), fds, len);
  if (sendmsg(0, &msg, MSG_NOSIGNAL) != sizeof packet)
    _exit(2);
  close(fence);
  held[slot] = (Frame){.buffer = g_object_ref(buffer)};
  g_timeout_add(33, presented, &held[slot]);
  return TRUE;
}

typedef struct {
  WPEView parent;
} PreviewView;
typedef struct {
  WPEViewClass parent;
} PreviewViewClass;
G_DEFINE_TYPE(PreviewView, preview_view, WPE_TYPE_VIEW)
static void preview_view_init(PreviewView *self) {}
static void preview_view_class_init(PreviewViewClass *klass) {
  klass->parent.render_buffer = render;
}

typedef struct {
  WPEDisplay parent;
} PreviewDisplay;
typedef struct {
  WPEDisplayClass parent;
} PreviewDisplayClass;
G_DEFINE_TYPE(PreviewDisplay, preview_display, WPE_TYPE_DISPLAY)
static void preview_display_init(PreviewDisplay *self) {}
static gboolean connect_display(WPEDisplay *display, GError **error) {
  return TRUE;
}
static WPEView *create_view(WPEDisplay *display) {
  return g_object_new(preview_view_get_type(), "display", display, NULL);
}
static gpointer egl_display(WPEDisplay *display, GError **error) {
  return wpe_display_get_egl_display(backend, error);
}
static WPEDRMDevice *drm_device(WPEDisplay *display) {
  return wpe_display_get_drm_device(backend);
}
static void preview_display_class_init(PreviewDisplayClass *klass) {
  klass->parent.connect = connect_display;
  klass->parent.create_view = create_view;
  klass->parent.get_egl_display = egl_display;
  klass->parent.get_drm_device = drm_device;
}

static gboolean policy(WebKitWebView *web, WebKitPolicyDecision *decision,
                       WebKitPolicyDecisionType type, gpointer data) {
  if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) {
    WebKitResponsePolicyDecision *response =
        WEBKIT_RESPONSE_POLICY_DECISION(decision);
    if (webkit_response_policy_decision_is_mime_type_supported(response))
      return FALSE;
  }
  if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION) {
    WebKitNavigationAction *action =
        webkit_navigation_policy_decision_get_navigation_action(
            WEBKIT_NAVIGATION_POLICY_DECISION(decision));
    const char *uri = webkit_uri_request_get_uri(
        webkit_navigation_action_get_request(action));
    if (!webkit_navigation_action_is_redirect(action) &&
        (!g_strcmp0(uri, url) || !g_strcmp0(uri, "about:srcdoc")))
      return FALSE;
  }
  webkit_policy_decision_ignore(decision);
  return TRUE;
}

static gboolean deny(WebKitWebView *web, WebKitPermissionRequest *request,
                     gpointer data) {
  webkit_permission_request_deny(request);
  return TRUE;
}
static void failed(void) { _exit(2); }

static gboolean probe(gpointer data);

static void checked(GObject *source, GAsyncResult *result, gpointer data) {
  static gboolean ready;
  JSCValue *value = webkit_web_view_evaluate_javascript_finish(
      WEBKIT_WEB_VIEW(source), result, NULL);
  if (!value || !jsc_value_is_number(value))
    _exit(2);
  double status = jsc_value_to_double(value);
  g_object_unref(value);
  if (status == 1) {
    uint32_t heartbeat = READY_MAGIC;
    if (send(0, &heartbeat, sizeof heartbeat, MSG_NOSIGNAL | MSG_DONTWAIT) !=
        sizeof heartbeat)
      _exit(2);
    ready = TRUE;
  } else if (status != 0 || ready) {
    _exit(2);
  }
  // Schedule from completion so a stalled web process cannot queue more work.
  g_timeout_add(ready ? 500 : 100, probe, source);
}

static gboolean probe(gpointer data) {
  WebKitWebView *web = WEBKIT_WEB_VIEW(data);
  if (g_strcmp0(webkit_web_view_get_uri(web), url))
    _exit(2);
  webkit_web_view_evaluate_javascript(web, health, -1, NULL, NULL, NULL,
                                     checked, NULL);
  return G_SOURCE_REMOVE;
}

static void load_changed(WebKitWebView *web, WebKitLoadEvent event,
                         gpointer data) {
  static gboolean committed;
  if (committed && event == WEBKIT_LOAD_STARTED)
    _exit(2);
  if (event == WEBKIT_LOAD_COMMITTED) {
    committed = TRUE;
    probe(web);
  }
}

int main(int argc, char **argv) {
  if (argc != 2)
    return 2;
  health = argv[1];
  ssize_t size = recv(0, url, sizeof url, MSG_TRUNC);
  if (size <= 0 || size >= (ssize_t)sizeof url ||
      !g_regex_match_simple("^http://127\\.0\\.0\\.1:[0-9]+/obs/"
                            "rehearsal-[a-f0-9]+\\?key=[A-Za-z0-9_-]+$",
                            url, 0, 0))
    return 2;
  backend = wpe_display_headless_new();
  WPEDisplay *display = g_object_new(preview_display_get_type(), NULL);
  if (!wpe_display_connect(backend, NULL) ||
      !wpe_display_connect(display, NULL))
    return 2;
  WebKitNetworkSession *session = webkit_network_session_new_ephemeral();
  WebKitWebView *web = g_object_new(WEBKIT_TYPE_WEB_VIEW, "display", display,
                                    "network-session", session, NULL);
  g_signal_connect(web, "decide-policy", G_CALLBACK(policy), NULL);
  g_signal_connect(web, "permission-request", G_CALLBACK(deny), NULL);
  g_signal_connect(web, "load-changed", G_CALLBACK(load_changed), NULL);
  g_signal_connect_swapped(web, "close", G_CALLBACK(failed), NULL);
  g_signal_connect_swapped(web, "web-process-terminated", G_CALLBACK(failed),
                           NULL);
  g_signal_connect_swapped(web, "load-failed", G_CALLBACK(failed), NULL);
  g_signal_connect_swapped(session, "download-started", G_CALLBACK(failed),
                           NULL);
  WebKitSettings *settings = webkit_web_view_get_settings(web);
  webkit_settings_set_enable_webrtc(settings, FALSE);
  webkit_settings_set_enable_media_stream(settings, FALSE);
  webkit_settings_set_javascript_can_access_clipboard(settings, FALSE);
  webkit_settings_set_javascript_can_open_windows_automatically(settings,
                                                                FALSE);
  webkit_settings_set_enable_developer_extras(settings, FALSE);
  webkit_web_view_set_is_muted(web, TRUE);
  view = webkit_web_view_get_wpe_view(web);
  toplevel = g_object_new(WPE_TYPE_TOPLEVEL_HEADLESS, "display", display,
                          "max-views", 1, NULL);
  wpe_view_set_toplevel(view, toplevel);
  wpe_toplevel_resize(toplevel, 640, 360);
  wpe_view_resized(view, 640, 360);
  wpe_view_map(view);
  g_unix_fd_add(0, G_IO_IN | G_IO_HUP | G_IO_ERR, handle_control, NULL);
  WebKitColor transparent = {0};
  webkit_web_view_set_background_color(web, &transparent);
  webkit_web_view_load_uri(web, url);
  g_main_loop_run(g_main_loop_new(NULL, FALSE));
  return 0;
}
