# FactoryMind: Adaptive Digital Twin Platform

FactoryMind is a Next.js web application that serves as an interface for an Adaptive Hardware-in-the-Loop Digital Twin (AHIL-DT) platform. It provides a suite of AI-powered tools for monitoring, analyzing, and optimizing factory production lines in real-time.

## Features

This application simulates the user interface for a sophisticated digital twin, including the following features:

-   **Interactive Visualization Dashboard**: A real-time overview of the factory's digital twin, including key performance indicators (KPIs) and a live, animated visualization of the production line.
-   **AI-Driven Predictive Maintenance**: Analyze real-time sensor data to detect equipment faults, predict the remaining useful life (RUL), and receive suggested maintenance actions to prevent failures.
-   **Multi-Objective Reconfiguration Engine**: Run "what-if" scenarios to find optimal factory configurations. The AI engine suggests changes to maximize throughput, minimize energy consumption, and improve ergonomics.
-   **Advanced Ergonomics Analysis**:
    -   **Live Monitoring**: Uses a live webcam feed to provide real-time ergonomic analysis and alerts for operators at their workstations.
    -   **Video Analysis**: Upload pre-recorded videos of workstation tasks for a detailed ergonomic assessment, including risk scoring and improvement suggestions.
-   **Secure Over-the-Air Deployment Simulation**: A UI simulation for deploying new, optimized configurations to the factory floor, complete with a safety confirmation dialog.
-   **Comprehensive Analytics & Reporting**: A dedicated page for historical trend analysis, energy usage reports, and ergonomic scorecards.

## Getting Started

This is a [Next.js](https://nextjs.org/) project bootstrapped with `create-next-app`.

First, install the dependencies:

```bash
npm install
```

Then, run the development server:

```bash
npm run dev
```

Open [http://localhost:9002](http://localhost:9002) with your browser to see the result.

## Tech Stack

-   **Frontend**: [Next.js](https://nextjs.org/) (React)
-   **Styling**: [Tailwind CSS](https://tailwindcss.com/)
-   **UI Components**: [ShadCN UI](https://ui.shadcn.com/)
-   **Generative AI**: [Google Genkit](https://firebase.google.com/docs/genkit)
-   **Icons**: [Lucide React](https://lucide.dev/)
-   **Charts**: [Recharts](https://recharts.org/)
