FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --fetch-retries=5 --fetch-retry-mintimeout=2000 --fetch-retry-maxtimeout=15000
COPY tracing.js server.js ./
ENV NODE_ENV=production
EXPOSE 3001
CMD ["node", "server.js"]