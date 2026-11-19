FROM nginx:1.27-alpine

COPY index.html manifest.json icon.svg app.js service-worker.js /usr/share/nginx/html/
COPY shared/ /usr/share/nginx/html/shared/
COPY mobile-app/ /usr/share/nginx/html/mobile-app/
COPY admin-web/ /usr/share/nginx/html/admin-web/
COPY infrastructure/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
