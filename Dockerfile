FROM node:22-slim

RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --include=dev

COPY . .
RUN npm run db:generate && npm run build

ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "start"]
