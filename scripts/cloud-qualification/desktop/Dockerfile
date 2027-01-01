# An offline X desktop for the disposable local rehearsal. No provider tools.
FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    xvfb x11vnc openbox xterm websockify socat python3-tk fonts-dejavu-core x11-utils \
 && rm -rf /var/lib/apt/lists/* && useradd -m -u 12001 visitor
COPY desktop.py start.sh /opt/
ENV DISPLAY=:91 HOME=/tmp/session
USER visitor
ENTRYPOINT ["sh", "/opt/start.sh"]
