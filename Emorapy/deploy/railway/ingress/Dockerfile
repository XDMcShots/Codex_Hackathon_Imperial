FROM nginxinc/nginx-unprivileged:1.30.4-alpine

ENV NGINX_ENVSUBST_FILTER="^(PORT|APP_PRIVATE_HOST|APP_PRIVATE_PORT|PRIVATE_DNS_RESOLVER)$"

COPY --chown=nginx:nginx default.conf.template /etc/nginx/templates/default.conf.template

RUN PORT=8080 \
    APP_PRIVATE_HOST=127.0.0.1 \
    APP_PRIVATE_PORT=3000 \
    PRIVATE_DNS_RESOLVER=127.0.0.11 \
    /docker-entrypoint.sh nginx -t

EXPOSE 8080
