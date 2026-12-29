# An offline X desktop for the disposable local rehearsal. No provider tools.
FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    xvfb x11vnc openbox xterm websockify socat python3-tk python3-xlib fonts-dejavu-core x11-utils \
 && rm -rf /var/lib/apt/lists/* && useradd -m -u 12001 visitor && useradd -m -u 12002 displayd \
 && install -d -o displayd -m 1777 /tmp/.X11-unix
COPY ready.py release.py desktop.py start.sh session.sh /opt/
ENV DISPLAY=:91 HOME=/tmp/session
USER displayd
ENTRYPOINT ["bash", "/opt/start.sh"]
