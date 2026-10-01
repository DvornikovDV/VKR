# Modbus TCP Simulator

A self-contained Node.js Modbus TCP simulator for local testing.

## Prerequisites

- Node.js installed

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```

## Running

Run the simulator:
```bash
npm start
```

By default, it listens on port `502`. If you need to use a different port, set the `PORT` environment variable:

```bash
set PORT=5020
npm start
```

## Features

- **Coils & Discrete Inputs**: Supports 100 coils and discrete inputs (addresses 0-99).
- **Holding Registers**: Supports 100 holding registers (addresses 0-99). Initialized with some dummy values.
- **Input Registers**: Supports 100 input registers. Addresses 0-9 are updated with random values every 2 seconds to simulate changing telemetry data.
- **Logging**: Prints set commands to the console to verify that the Edge server is writing to the simulator.
