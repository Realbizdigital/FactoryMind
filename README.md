# FactoryMind: Adaptive Digital Twin Platform

## 1. Introduction

FactoryMind is a Next.js web application that serves as an advanced interface for an **Adaptive Hardware-in-the-Loop Digital Twin (AHIL-DT)** platform. It provides a suite of AI-powered tools designed for the comprehensive monitoring, analysis, and optimization of factory production lines in real-time.

The core concept of the AHIL-DT is to create a living digital replica of a physical factory. This "digital twin" is not just a static model; it's continuously updated with real-time data from IoT sensors on the factory floor ("Hardware-in-the-Loop"). The "Adaptive" nature comes from the integrated AI engine, which analyzes this data to learn the factory's behavior, predict future states, and recommend optimal adjustments.

This application simulates the sophisticated user interface for such a system, allowing operators, engineers, and managers to interact with the digital twin to drive efficiency, safety, and productivity.

## 2. Implemented Features

This section details the features that are currently implemented in the FactoryMind simulation.

### 2.1 Interactive Visualization Dashboard

The central hub of the application, providing a real-time, at-a-glance overview of the factory's operational status.

- **Key Performance Indicators (KPIs)**: Displays critical metrics such as machine uptime, Hardware-in-the-Loop (HIL) synchronization latency, production rates, and the number of active faults.
- **Live Production Line Visualization**: Features a dynamic, animated 3D-style representation of the factory floor. It includes a moving conveyor belt and robotic arms with color-coded status indicators (e.g., green for nominal, yellow for warning, red for error/fault), providing an intuitive visual status of each workstation.

### 2.2 AI-Driven Predictive Maintenance

This module moves beyond reactive maintenance by forecasting equipment failures before they happen, a concept known as **Remaining Useful Life (RUL)** prediction.

- **Real-time Analysis**: Users can input simulated sensor data (e.g., temperature, pressure, vibration, voltage) for a specific piece of equipment using interactive sliders.
- **AI-Powered Prediction**: The Genkit-powered AI flow analyzes the data, detects anomalies, and predicts the equipment's RUL (e.g., "15 days," "2000 cycles").
- **Actionable Insights**: Based on the analysis, the system provides a confidence score for its prediction and suggests concrete maintenance actions (e.g., "Schedule lubrication for bearing assembly within 48 hours," "Replace coolant filter").

### 2.3 Multi-Objective Reconfiguration Engine

This powerful tool allows users to run "what-if" scenarios to find the most optimal factory configuration based on competing objectives.

- **Goal Definition**: Users can select multiple optimization goals from a checklist, such as maximizing production throughput, minimizing energy consumption, or improving operator ergonomics.
- **Constraint-Based Analysis**: Users define operational constraints in a text area (e.g., "Maintain quality score above 98%," "Robot arm speed not to exceed 1.5 m/s").
- **AI-Generated Suggestions**: The AI engine analyzes the goals and constraints to generate a new, optimized factory configuration (e.g., "Increase conveyor speed by 15%, re-allocate Task A to Station 3").
- **Performance Comparison**: The results are presented in a clear chart, comparing the predicted performance of the new configuration against the current setup across all target metrics.

### 2.4 Advanced Ergonomics Analysis

A dedicated suite of tools to enhance operator safety and well-being.

- **Live Ergonomics Monitoring**:
  - Utilizes a live webcam feed to perform real-time ergonomic analysis of an operator at their workstation.
  - When enabled, analysis sends sequential snapshots for posture feedback, identifying risks like over-reaching or poor neck/back angles. Sessions stop after 12 requests and stop when the tab is hidden.
  - The UI displays a live posture description and a boolean "Optimal/Not Optimal" status.
- **Ergonomics Video Analysis**:
  - Allows users to upload pre-recorded videos of workstation tasks for a more in-depth assessment.
  - The AI analyzes the entire video to produce an overall ergonomic score (0-100), identifies specific risk factors with timestamps, assesses operator fatigue, and provides a list of actionable suggestions for improvement.

### 2.5 Deployment Simulation

Optimization results include a simulated deployment confirmation and progress indicator. The dialog explicitly states that no production hardware is connected and no real safety protocol is executed. This is a UI demonstration, not an OTA update implementation.

### 2.6 Saved Reports and Review Workflow

The Reporting page retains opt-in analysis summaries and metrics in the current browser, with custom report titles, type/status/text/date filters, review and reopen actions, confirmed deletion, and filtered CSV export. Sample data is clearly labeled and remains separate from saved history. It does not retain uploaded videos, camera frames, or raw sensor readings.

### 2.7 Offline Capacity and Energy Planning

The Capacity Planning page compares baseline and scenario inputs for daily good output, OEE, energy use, daily energy cost, and cost per good unit. It validates assumptions, handles zero-output cases, and displays the calculation method and modeling limits. Users can save planning summaries to reports without an AI provider key.

## 3. Tech Stack

- **Framework**: [Next.js](https://nextjs.org/) (React App Router)
- **Language**: [TypeScript](https://www.typescriptlang.org/)
- **Generative AI**: [Google Genkit](https://firebase.google.com/docs/genkit)
- **Styling**: [Tailwind CSS](https://tailwindcss.com/)
- **UI Components**: [ShadCN UI](https://ui.shadcn.com/)
- **Icons**: [Lucide React](https://lucide.dev/)
- **Charts**: [Recharts](https://recharts.org/)

## 4. Getting Started

This is a [Next.js](https://nextjs.org/) project bootstrapped with `create-next-app`.

### 4.1. Prerequisites

- Node.js 22 or later
- npm (use the committed package-lock.json)

### 4.2. Installation

First, install the project dependencies:

```bash
npm ci
```

### 4.3. Running the Development Server

To run the application in development mode, execute the following command:

```bash
npm run dev
```

This will start the Next.js development server, typically on port 9002. Open [http://localhost:9002](http://localhost:9002) with your browser to see the result.

The application pages will automatically reload as you make changes to the code.

## Environment and reproducible setup

Clone the repository, run `npm ci`, copy `.env.example` to `.env.local`, and run `npm run dev`.
On PowerShell use `Copy-Item .env.example .env.local`; on Unix use `cp .env.example .env.local`.
Set `GOOGLE_GENAI_API_KEY` to a server-only key from [Google AI Studio](https://aistudio.google.com/apikey).
The dashboard renders without a key; AI analysis requires a valid key and may incur provider charges.
No Firebase environment variables are read by this application; the unused Firebase client package has been removed.
Never commit real keys or put the Google key in a `NEXT_PUBLIC_` variable.

## Quality checks

```sh
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
npm start
```

Production uses port 3000; development uses port 9002. Tests mock AI providers and require no credentials.
Vitest enforces coverage thresholds for server actions; this is not a claim of whole-application coverage.
GitHub Actions requires the checks above and reports a separate, advisory high-severity production dependency audit on every push and PR. The audit job is allowed to fail because the upstream dependency tree includes advisories without compatible fixes; inspect its output before deploying.
Use `npm run format` before committing. Dependabot checks npm and Actions dependencies weekly.

## Architecture

```mermaid
flowchart LR
  UI[React dashboard forms] --> Actions[Next.js server actions]
  Actions --> Validation[Zod validation and size limits]
  Validation --> Flows[Genkit flows and output schemas]
  Flows --> Gemini[Google Gemini API]
  Gemini --> UI
```

`src/app/actions/factory.ts` validates external inputs and translates provider failures into generic UI errors.
Failures emit JSON events with error class only; submitted videos, sensor data, and provider messages are omitted.
The dashboard uses simulated sensor data. OTA deployment and current-performance comparison are simulations.
There is no authentication or request quota: add access control and rate limiting before exposing paid AI actions publicly.
Video analysis accepts MP4, WebM, or QuickTime files up to 500 KB to stay below the default Next.js action request limit.
Live snapshots accept bounded JPEG, PNG, and WebP data URIs. MIME declarations are checked, not file contents.

## Docker

```sh
docker build -t factorymind .
docker run --rm -p 3000:3000 --env-file .env.local factorymind
```

The multi-stage image runs standalone Next.js as a non-root user. Supply credentials only at runtime.
Docker itself is required to validate this deployment path.

## Contributing

Keep each feature or fix focused and include tests for its behavior. Run all quality checks before opening a PR.
Do not manufacture commits, contributors, or releases to improve a score; maintenance history must reflect real work.

## Reporting and capacity planning

- **Capacity Planning** (`/dashboard/planning`) works without an AI key. Compare baseline and scenario assumptions for machine capacity, OEE, scheduled energy, and energy cost. Expand the calculation method to inspect formulas and limits. Estimates do not include factory bottlenecks, demand charges, or material costs.
- **Saved Reports** (`/dashboard/reporting`) replaces the reporting placeholder. Use **Save to reports** after a successful fault, optimization, or ergonomics analysis, or after creating a capacity plan. Name the report to identify a workstation or shift. Saving is opt-in.
- Reports retain at most 200 summaries and metric sets in the current browser's localStorage. No uploaded media or raw sensor inputs are stored. This is not a shared database or an encrypted archive; export before clearing site data. Provider-generated summaries can contain sensitive information, so review them before saving or exporting.
- Filter reports by analysis type, review status, search text, or inclusive UTC dates. Mark reports reviewed, reopen them, or confirm deletion. CSV exports contain only matching rows and neutralize spreadsheet formula prefixes. Sample reports are clearly labeled and never saved into real history.
- Review status records a local workflow choice; it is not a safety approval or hardware deployment authorization. Planner cost values use the selected currency and entered tariff without exchange-rate conversion.

## Live analysis privacy and request limits

The camera opens only after **Enable Camera**. Preview stays local until analysis is enabled. Each analysis sends a resized JPEG snapshot to Google AI. Requests run sequentially, with five seconds after completion before the next request. A session stops after 12 requests, on a provider error, when the camera is stopped, when the page is hidden, or when the component unmounts. Stale responses are discarded and delayed camera permissions are cleaned up.

Stopping cannot cancel an already-submitted provider request. Session limits are client-side cost controls, not authentication or a server-enforced spending quota. Restarting creates a new session. Do not expose paid actions publicly without server-side access controls and usage budgets.

## Operations

`GET /api/health` returns an uncached liveness response and an `aiConfigured` boolean. This checks only whether a supported key variable is present; it does not validate the key or call Google. Use `/api/health` for an HTTP liveness probe, and use deployment-specific readiness checks for real dependencies.

The workspace includes a mobile sidebar toggle, keyboard skip navigation, and a route error screen with retry. Its header labels factory visuals as simulations. The core business-logic coverage scope includes server actions, report storage/export, capacity calculations, and the live-session controller; it is not whole-application coverage.
