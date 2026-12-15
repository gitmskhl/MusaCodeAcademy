# Musa Code Academy

An online programming education platform with interactive lessons, code submissions and automated exercise checking.

Live website: [mcodeacademy.ru](https://mcodeacademy.ru/)

## Features

- Course, section, lesson and exercise management.
- User authentication, enrollment and learning progress tracking.
- Browser-based code editing and Markdown lesson content.
- Automated submission checking against test cases using a background worker.
- Administration tools, homework and notifications.

## Architecture

```mermaid
flowchart LR
    Browser --> API[FastAPI application]
    API --> DB[(PostgreSQL)]
    API --> Queue[(Redis)]
    Queue --> Worker[Submission worker]
    Worker --> Runner[Docker execution environment]
    Worker --> DB
    Browser --> API
```

The FastAPI application serves HTTP APIs and server-rendered pages. PostgreSQL stores application data, while Redis supports background submission processing. A separate worker processes submissions and uses a Docker-based Python execution environment.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Backend | Python 3.12, FastAPI, Pydantic, async SQLAlchemy |
| Data | PostgreSQL 17, asyncpg, Alembic, Redis 7 |
| Frontend | Jinja2, JavaScript, CodeMirror 6, Marked |
| Infrastructure | Docker, Docker Compose, Uvicorn |
| Testing | pytest, pytest-asyncio |

## Source layout

| Path | Responsibility |
| --- | --- |
| [app/api/routers](app/api/routers) | API routes |
| [app/models](app/models) | Database models |
| [app/schemas](app/schemas) | Request and response schemas |
| [app/services](app/services) | Application logic |
| [app/queue](app/queue) | Submission queue integration |
| [app/templates](app/templates) | Server-rendered pages |
| [app/static](app/static) | Frontend assets |
| [worker](worker) | Background submission processing |
| [alembic](alembic) | Database migrations |
| [tests](tests) | Test suites |

## Deployment overview

[compose.yaml](compose.yaml) defines PostgreSQL, Redis, the web application, a sandbox image build service and a background worker. The application applies Alembic migrations on startup. The [Dockerfile](Dockerfile) builds frontend assets with Node.js before creating the Python runtime image.

To configure a local deployment, clone the repository and inspect the Compose file and [application settings](app/core/config.py). Supply the required environment variables through a local, untracked `.env` file, including database credentials and application secrets.

From the project directory, after configuring the environment:

```bash
docker compose up --build
```

The application exposes port 8000. The API schema is available at `/openapi.json`.

**Security note:** the worker accesses the host Docker socket to launch execution containers. Use a trusted, appropriately restricted deployment environment; containerization alone should not be treated as a complete security boundary for untrusted code. Do not commit deployment credentials.

## Project focus

This project brings together API development, relational data modeling, asynchronous background processing, browser-based code editing and containerized deployment in one application.
