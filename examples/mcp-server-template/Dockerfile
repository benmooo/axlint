FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs tools.mjs ./
EXPOSE 8787
CMD ["node", "server.mjs"]
