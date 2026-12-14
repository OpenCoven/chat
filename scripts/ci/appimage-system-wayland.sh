# Appended to the pinned GTK plugin, after dependency collection and before
# AppImage generation/signing. Fedora Mesa needs wl_fixes_interface from the
# host Wayland client even on X11. Never touch the host library directory.
case "${APPDIR:-}" in
  /*.AppDir) ;;
  *) echo 'Expected a Tauri AppDir' >&2; exit 1 ;;
esac
if [ "$(realpath "$APPDIR/usr/lib")" != "$APPDIR/usr/lib" ]; then
  echo 'Refusing a redirected AppDir library directory' >&2
  exit 1
fi
rm -f -- "$APPDIR/usr/lib/libwayland-client.so.0" || exit 1
