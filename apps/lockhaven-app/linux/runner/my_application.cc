#include "my_application.h"

#include <flutter_linux/flutter_linux.h>

#include "flutter/generated_plugin_registrant.h"

struct _MyApplication {
  GtkApplication parent_instance;
  char** dart_entrypoint_arguments;
  GtkWindow* window;
  FlMethodChannel* links;
};

G_DEFINE_TYPE(MyApplication, my_application, GTK_TYPE_APPLICATION)

// Called when first Flutter frame received.
static void first_frame_cb(MyApplication* self, FlView* view) {
  gtk_widget_show(gtk_widget_get_toplevel(GTK_WIDGET(view)));
}

// Shows a request as a desktop notification, or takes it back. Clicking one
// brings the window to the front. A Flatpak needs no permission for this.
static void links_call_cb(FlMethodChannel* channel, FlMethodCall* call,
                          gpointer data) {
  GApplication* application = G_APPLICATION(data);
  const gchar* method = fl_method_call_get_name(call);
  FlValue* args = fl_method_call_get_args(call);
  if (strcmp(method, "notify") == 0) {
    auto text = [args](const char* key) {
      return fl_value_get_string(fl_value_lookup_string(args, key));
    };
    g_autoptr(GNotification) notification = g_notification_new(text("title"));
    g_notification_set_body(notification, text("body"));
    g_notification_set_priority(notification, G_NOTIFICATION_PRIORITY_HIGH);
    g_application_send_notification(application, text("id"), notification);
  } else if (strcmp(method, "withdraw") == 0) {
    g_application_withdraw_notification(application, fl_value_get_string(args));
  } else {
    fl_method_call_respond_not_implemented(call, nullptr);
    return;
  }
  fl_method_call_respond_success(call, nullptr, nullptr);
}

// Implements GApplication::activate.
static void my_application_activate(GApplication* application) {
  MyApplication* self = MY_APPLICATION(application);
  if (self->window != nullptr) {
    gtk_window_present(self->window);
    return;
  }

  GtkWindow* window =
      GTK_WINDOW(gtk_application_window_new(GTK_APPLICATION(application)));
  self->window = window;
  g_object_add_weak_pointer(G_OBJECT(window),
                            reinterpret_cast<gpointer*>(&self->window));
  gtk_window_set_default_size(window, 1280, 800);

  gtk_window_set_title(window, "Keyonloan");

  g_autoptr(FlDartProject) project = fl_dart_project_new();
  fl_dart_project_set_dart_entrypoint_arguments(
      project, self->dart_entrypoint_arguments);

  FlView* view = fl_view_new(project);
  GdkRGBA background_color;
  gdk_rgba_parse(&background_color, "#f7fbfb");
  fl_view_set_background_color(view, &background_color);
  gtk_widget_show(GTK_WIDGET(view));
  gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));

  // Show the window when Flutter renders.
  // Requires the view to be realized so we can start rendering.
  g_signal_connect_swapped(view, "first-frame", G_CALLBACK(first_frame_cb),
                           self);
  gtk_widget_realize(GTK_WIDGET(view));

  fl_register_plugins(FL_PLUGIN_REGISTRY(view));

  g_autoptr(FlStandardMethodCodec) codec = fl_standard_method_codec_new();
  self->links = fl_method_channel_new(
      fl_engine_get_binary_messenger(fl_view_get_engine(view)),
      "lockhaven/links", FL_METHOD_CODEC(codec));
  fl_method_channel_set_method_call_handler(self->links, links_call_cb, self,
                                            nullptr);

  gtk_widget_grab_focus(GTK_WIDGET(view));
}

// Hands a link to the app that is already open.
static void open_link_cb(GSimpleAction* action, GVariant* link, gpointer data) {
  MyApplication* self = MY_APPLICATION(data);
  if (self->links == nullptr) return;
  g_autoptr(FlValue) value =
      fl_value_new_string(g_variant_get_string(link, nullptr));
  fl_method_channel_invoke_method(self->links, "open", value, nullptr, nullptr,
                                  nullptr);
}

// Implements GApplication::local_command_line.
static gboolean my_application_local_command_line(GApplication* application,
                                                  gchar*** arguments,
                                                  int* exit_status) {
  MyApplication* self = MY_APPLICATION(application);
  // Strip out the first argument as it is the binary name.
  self->dart_entrypoint_arguments = g_strdupv(*arguments + 1);

  g_autoptr(GError) error = nullptr;
  if (!g_application_register(application, nullptr, &error)) {
    g_warning("Failed to register: %s", error->message);
    *exit_status = 1;
    return TRUE;
  }

  if (g_application_get_is_remote(application) &&
      self->dart_entrypoint_arguments[0] != nullptr) {
    g_action_group_activate_action(
        G_ACTION_GROUP(application), "open-link",
        g_variant_new_string(self->dart_entrypoint_arguments[0]));
  }
  g_application_activate(application);
  *exit_status = 0;

  return TRUE;
}

// Implements GApplication::startup.
static void my_application_startup(GApplication* application) {
  G_APPLICATION_CLASS(my_application_parent_class)->startup(application);

  g_autoptr(GSimpleAction) open_link =
      g_simple_action_new("open-link", G_VARIANT_TYPE_STRING);
  g_signal_connect(open_link, "activate", G_CALLBACK(open_link_cb),
                   application);
  g_action_map_add_action(G_ACTION_MAP(application), G_ACTION(open_link));
}

// Implements GApplication::shutdown.
static void my_application_shutdown(GApplication* application) {
  // MyApplication* self = MY_APPLICATION(object);

  // Perform any actions required at application shutdown.

  G_APPLICATION_CLASS(my_application_parent_class)->shutdown(application);
}

// Implements GObject::dispose.
static void my_application_dispose(GObject* object) {
  MyApplication* self = MY_APPLICATION(object);
  g_clear_pointer(&self->dart_entrypoint_arguments, g_strfreev);
  g_clear_object(&self->links);
  G_OBJECT_CLASS(my_application_parent_class)->dispose(object);
}

static void my_application_class_init(MyApplicationClass* klass) {
  G_APPLICATION_CLASS(klass)->activate = my_application_activate;
  G_APPLICATION_CLASS(klass)->local_command_line =
      my_application_local_command_line;
  G_APPLICATION_CLASS(klass)->startup = my_application_startup;
  G_APPLICATION_CLASS(klass)->shutdown = my_application_shutdown;
  G_OBJECT_CLASS(klass)->dispose = my_application_dispose;
}

static void my_application_init(MyApplication* self) {}

MyApplication* my_application_new() {
  // Set the program name to the application ID, which helps various systems
  // like GTK and desktop environments map this running application to its
  // corresponding .desktop file. This ensures better integration by allowing
  // the application to be recognized beyond its binary name.
  // A Flatpak may only use its own ID.
  const gchar* flatpak = g_getenv("FLATPAK_ID");
  const gchar* id = flatpak != nullptr ? flatpak : APPLICATION_ID;
  g_set_prgname(id);

  return MY_APPLICATION(g_object_new(my_application_get_type(),
                                     "application-id", id, "flags",
                                     static_cast<GApplicationFlags>(0),
                                     nullptr));
}
