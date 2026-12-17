# AI Reviewer Agent

AI-powered SaaS that analyzes websites, blogs, landing pages, and customer reviews — delivering summaries, SEO insights, UX feedback, sentiment analysis, and actionable recommendations.

---

## Table of Contents

- [Overview](#overview)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Running Locally](#running-locally)
- [Running with Docker](#running-with-docker)
- [API Reference](#api-reference)
- [Deployment](#deployment)
- [Roadmap](#roadmap)

---

## Overview

AI Reviewer Agent takes a URL or raw text as input and produces a structured analysis report including:

- **Summary** — what the page/content is about
- **Strengths & Weaknesses** — objective evaluation
- **Sentiment Analysis** — tone and emotional signals
- **SEO Insights** — meta tags, keyword density, heading structure
- **UX Feedback** — layout, readability, CTAs
- **Actionable Recommendations** — prioritized next steps

---

## Tech Stack

### Frontend
| Tool | Purpose |
|------|---------|
| Next.js 14 (App Router) | React framework |
| TypeScript | Type safety |
| Tailwind CSS | Utility-first styling |
| shadcn/ui | Component library |
| Zustand | Client state management |
| React Query (TanStack) | Server state + caching |

### Backend
| Tool | Purpose |
|------|---------|
| FastAPI | REST API framework |
| Python 3.11+ | Backend language |
| SQLAlchemy | ORM |
| PostgreSQL | Primary database |
| Pydantic v2 | Schema validation |
| Alembic | Database migrations |

### AI / Scraping
| Tool | Purpose |
|------|---------|
| OpenAI API | LLM inference |
| Playwright | Headless browser scraping |
| BeautifulSoup4 | HTML parsing |

### DevOps
| Tool | Purpose |
|------|---------|
| Docker + Docker Compose | Local dev containerization |
| Vercel | Frontend deployment |
| Railway | Backend deployment |

---

## Project Structure

```
ai-reviewer-agent/
├── frontend/                        # Next.js App Router frontend
│   ├── src/
│   │   ├── app/                     # App Router pages
│   │   │   ├── layout.tsx           # Root layout
│   │   │   ├── page.tsx             # Landing page
│   │   │   ├── dashboard/           # Dashboard route
│   │   │   │   └── page.tsx
│   │   │   ├── analyze/             # Analyze route
│   │   │   │   └── page.tsx
│   │   │   ├── reviews/             # Reviews route
│   │   │   │   └── page.tsx
│   │   │   └── auth/                # Auth routes
│   │   │       ├── login/page.tsx
│   │   │       └── register/page.tsx
│   │   ├── components/
│   │   │   ├── layout/              # Sidebar, Navbar, Shell
│   │   │   │   ├── Sidebar.tsx
│   │   │   │   ├── Navbar.tsx
│   │   │   │   └── AppShell.tsx
│   │   │   ├── features/
│   │   │   │   ├── analyzer/        # URL analyzer components
│   │   │   │   │   ├── AnalyzerForm.tsx
│   │   │   │   │   ├── AnalysisResult.tsx
│   │   │   │   │   └── AnalysisSkeleton.tsx
│   │   │   │   ├── reviews/         # Review analysis components
│   │   │   │   │   ├── ReviewInput.tsx
│   │   │   │   │   └── ReviewResult.tsx
│   │   │   │   └── dashboard/       # Dashboard widgets
│   │   │   │       ├── StatsCard.tsx
│   │   │   │       ├── RecentAnalyses.tsx
│   │   │   │       └── SentimentChart.tsx
│   │   │   └── ui/                  # shadcn/ui components (auto-generated)
│   │   ├── hooks/                   # Custom React hooks
│   │   │   ├── useAnalysis.ts
│   │   │   └── useReviews.ts
│   │   ├── lib/                     # Utilities
│   │   │   ├── api.ts               # Axios instance
│   │   │   ├── queryClient.ts       # React Query config
│   │   │   └── utils.ts             # Helper functions
│   │   ├── store/                   # Zustand stores
│   │   │   └── analysisStore.ts
│   │   └── types/                   # TypeScript interfaces
│   │       ├── analysis.ts
│   │       └── review.ts
│   ├── public/
│   ├── .env.local.example
│   ├── next.config.js
│   ├── tailwind.config.ts
│   ├── tsconfig.json
│   └── package.json
│
├── backend/                         # FastAPI backend
│   ├── app/
│   │   ├── main.py                  # FastAPI entry point
│   │   ├── api/
│   │   │   └── v1/
│   │   │       ├── router.py        # Aggregated router
│   │   │       └── routes/
│   │   │           ├── analysis.py  # /analyze endpoints
│   │   │           ├── reviews.py   # /reviews endpoints
│   │   │           └── health.py    # /health endpoint
│   │   ├── core/
│   │   │   ├── config.py            # Settings via pydantic-settings
│   │   │   └── dependencies.py      # Shared DI (db session, etc.)
│   │   ├── db/
│   │   │   ├── base.py              # SQLAlchemy Base
│   │   │   └── session.py           # DB engine + session factory
│   │   ├── models/                  # SQLAlchemy ORM models
│   │   │   ├── analysis.py
│   │   │   └── review.py
│   │   ├── schemas/                 # Pydantic request/response schemas
│   │   │   ├── analysis.py
│   │   │   └── review.py
│   │   ├── services/
│   │   │   ├── ai/
│   │   │   │   ├── base.py          # Abstract AI service
│   │   │   │   ├── openai_service.py
│   │   │   │   └── prompts.py       # Prompt templates
│   │   │   └── scraper/
│   │   │       ├── playwright_scraper.py
│   │   │       └── parser.py        # BeautifulSoup parsing
│   │   └── utils/
│   │       └── text.py              # Text cleanup helpers
│   ├── alembic/                     # DB migrations
│   │   ├── env.py
│   │   └── versions/
│   ├── tests/
│   │   ├── test_analysis.py
│   │   └── test_reviews.py
│   ├── .env.example
│   ├── alembic.ini
│   ├── Dockerfile
│   └── requirements.txt
│
├── docker-compose.yml               # Full stack local dev
├── .gitignore
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- Python 3.11+
- PostgreSQL 15+ (or Docker)
- OpenAI API key
- Playwright browsers: `playwright install chromium`

### Clone

```bash
git clone https://github.com/yourname/ai-reviewer-agent.git
cd ai-reviewer-agent
```

---

## Environment Variables

### Frontend — `frontend/.env.local`

```env
NEXT_PUBLIC_API_URL=http://localhost:8000
```

### Backend — `backend/.env`

```env
DATABASE_URL=postgresql+asyncpg://postgres:password@localhost:5432/ai_reviewer
OPENAI_API_KEY=sk-...
SECRET_KEY=your-secret-key-here
ENVIRONMENT=development
CORS_ORIGINS=http://localhost:3000
```

---

## Running Locally

### Frontend

```bash
cd frontend
npm install
cp .env.local.example .env.local
npm run dev
# → http://localhost:3000
```

### Backend

```bash
cd backend
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
alembic upgrade head
uvicorn app.main:app --reload --port 8000
# → http://localhost:8000
```

---

## Running with Docker

```bash
# From project root
cp backend/.env.example backend/.env
# Fill in your OPENAI_API_KEY in backend/.env

docker-compose up --build
# Frontend → http://localhost:3000
# Backend  → http://localhost:8000
# Docs     → http://localhost:8000/docs
```

---

## API Reference

Interactive docs available at `http://localhost:8000/docs` (Swagger UI).

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check |
| POST | `/api/v1/analyze` | Analyze a URL |
| GET | `/api/v1/analyze/{id}` | Get analysis by ID |
| GET | `/api/v1/analyze` | List all analyses |
| POST | `/api/v1/reviews/analyze` | Analyze review text |
| GET | `/api/v1/reviews` | List all reviews |

---

## Deployment

### Frontend (Vercel)

```bash
cd frontend
vercel --prod
# Set NEXT_PUBLIC_API_URL to your Railway backend URL
```

### Backend (Railway)

1. Connect your GitHub repo to Railway
2. Set root directory to `backend/`
3. Add environment variables in Railway dashboard
4. Railway auto-detects Dockerfile

---

## Roadmap

- [x] Project scaffold
- [ ] URL analyzer (scrape + AI)
- [ ] Review sentiment analysis
- [ ] Dashboard analytics
- [ ] User authentication (JWT)
- [ ] Chrome extension
- [ ] Local LLM support (Ollama)
- [ ] Bulk URL analysis
- [ ] Export reports (PDF)