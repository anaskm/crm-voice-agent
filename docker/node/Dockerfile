FROM mcr.microsoft.com/playwright:v1.66.1-noble

RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb x11-xserver-utils openbox x11vnc novnc websockify \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# The source is part of the image, so it runs on Cloudflare. Locally, docker-compose mounts the
# project over /app, so code changes apply without a rebuild.
COPY src ./src
COPY public ./public

COPY docker/node/start.sh /usr/local/bin/start.sh
RUN chmod +x /usr/local/bin/start.sh

ENV DISPLAY=:99
# Largest size the virtual screen can be resized to (see start.sh and src/screen.ts).
ENV SCREEN_MAX=3840x2160
EXPOSE 3000
CMD ["start.sh"]
