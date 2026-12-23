# Node 22 porque Angular lo exige a partir de la 20, y porque Node 18 dejó de
# recibir parches. La etiqueta sin fijar trae siempre el último 22.x, que es lo
# que quiere Angular 22 (pide 22.22.3 como mínimo).
FROM node:22 AS builder

# Establece el directorio de trabajo
WORKDIR /app

# El lockfile determina cuándo hay que reinstalar las dependencias.
COPY package.json package-lock.json ./

# `npm ci` y no `npm install`: instala exactamente lo que dice el
# package-lock.json y falla si los dos no concuerdan. Es lo que hace que la
# imagen se construya igual hoy que dentro de un año, y lo que evita que una
# dependencia se cuele con otra versión sin que nadie lo note.
RUN npm ci

COPY . /app

# Identifica el código servido en el informe de soporte.
ARG CAJA_REVISION=
RUN case "$CAJA_REVISION" in *[!0-9A-Fa-f]*) CAJA_REVISION= ;; esac \
    && npm run build -- --define "__CAJA_REVISION__=\"$CAJA_REVISION\""

# Usa una imagen de NGINX para servir el frontend
FROM nginx:alpine

# Copia la salida de Angular al servidor NGINX
COPY --from=builder /app/dist/merge-pdf/browser /usr/share/nginx/html

# Deja un .gz al lado de cada archivo comprimible para que `gzip_static` lo
# sirva tal cual. Comprimir aquí una vez, al máximo, sale mejor que comprimir a
# nivel 6 en cada petición: los archivos llevan hash en el nombre y no cambian.
# `-k` conserva el original, que es lo que se envía a quien no acepte gzip.
RUN find /usr/share/nginx/html -type f \
      \( -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.html' \
         -o -name '*.svg' -o -name '*.json' \) \
      -exec gzip -9 -k {} \;

ENV NGINX_ENVSUBST_FILTER="^LIMITE_SUBIDA_MB$"
COPY --chmod=755 limite-subidas.envsh /docker-entrypoint.d/15-limite-subidas.envsh
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Exponer el puerto de NGINX
EXPOSE 80

# Comando para ejecutar NGINX
CMD ["nginx", "-g", "daemon off;"]
