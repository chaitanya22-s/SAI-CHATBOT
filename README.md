# SAI — AI Chat Assistant

A responsive React chat application powered by Google's Gemini API. The interface uses a blue, white, and beige palette.

## Requirements
- Node.js 18+
- A Google Gemini API key

## Setup

1. Extract the ZIP and open the project folder in a terminal.
2. Install dependencies:

   ```bash
   npm install
   ```

3. Create your environment file:

   - Windows PowerShell: `Copy-Item .env.example .env`
   - macOS/Linux: `cp .env.example .env`

4. Open `.env` and set your key:

   ```env
   GEMINI_API_KEY=your_actual_key
   GEMINI_MODEL=gemini-2.0-flash
   PORT=3001
   ```

5. Start the frontend and backend:

   ```bash
   npm run dev
   ```

6. Open **http://localhost:5173**.

## Production build

```bash
npm run build
npm start
```

The Express server serves the Gemini chat endpoint at `/api/chat`. For production hosting, configure your host to serve the Vite `dist` folder and route `/api` requests to the Node server, or add static serving to `server/index.js`.

## Security notes
- The Gemini API key is read only by the Node backend from `.env`.
- Never add the real key to React files, commit `.env`, or share the ZIP after inserting your private key.
- `.env.example` is a template only. Add your real key locally.
- The Creator-respect instruction is included in the assistant's system instruction, while keeping responses truthful and safe.

## Included features
- Gemini-powered conversational responses with recent conversation context
- Responsive blue / white / beige UI
- Starter prompts, loading indicator, copy response, and new conversation
- Server-side API key handling and basic request validation
