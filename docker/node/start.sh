#!/bin/sh
set -e

# Virtual display for the visible (headed) Chromium window.
# A restarted container keeps /tmp, so remove the previous run's display lock and socket first.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
# The screen is created at its largest size (SCREEN_MAX); the server resizes it to match the
# viewer's window (src/screen.ts).
Xvfb :99 -screen 0 "${SCREEN_MAX}x24" -nolisten tcp &
while [ ! -e /tmp/.X11-unix/X99 ]; do sleep 0.1; done

# Chrome leaves full screen to the window manager: without one, its window keeps its old size
# when the screen is resized.
openbox &

# Share the display over VNC, and serve noVNC so the control page can embed a live view.
# -xrandr resize: when the screen changes size, x11vnc sends the new size to noVNC.
# -viewonly: viewers can watch but not click or type, so they can't disturb the agent's actions.
# Both listen only inside the container; the Node server passes /vnc/* to websockify (src/server.ts).
x11vnc -display :99 -forever -shared -nopw -quiet -localhost -rfbport 5900 -xrandr resize -viewonly &
websockify --web /usr/share/novnc 127.0.0.1:6080 localhost:5900 &

exec npm start
