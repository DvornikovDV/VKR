const ModbusRTU = require("modbus-serial");

// Memory map for the simulator
const coils = new Array(100).fill(false);
const discreteInputs = new Array(100).fill(false);
const holdingRegisters = new Array(100).fill(0);
const inputRegisters = new Array(100).fill(0);

// Initialize with some dummy values
holdingRegisters[0] = 1234;
holdingRegisters[1] = 5678;

const vector = {
    getCoil: function(addr, unitID) {
        if (addr >= coils.length) return false;
        return coils[addr];
    },
    getDiscreteInput: function(addr, unitID) {
        if (addr >= discreteInputs.length) return false;
        return discreteInputs[addr];
    },
    getInputRegister: function(addr, unitID) {
        if (addr >= inputRegisters.length) return 0;
        return inputRegisters[addr];
    },
    getHoldingRegister: function(addr, unitID) {
        if (addr >= holdingRegisters.length) return 0;
        return holdingRegisters[addr];
    },
    setCoil: function(addr, value, unitID) {
        if (addr < coils.length) {
            coils[addr] = value;
            console.log(`[Simulator] Set Coil at address ${addr} to ${value}`);
        }
        return;
    },
    setRegister: function(addr, value, unitID) {
        if (addr < holdingRegisters.length) {
            holdingRegisters[addr] = value;
            console.log(`[Simulator] Set Holding Register at address ${addr} to ${value}`);
        }
        return;
    }
};

const port = process.env.PORT || 502;
const serverTCP = new ModbusRTU.ServerTCP(vector, { host: "0.0.0.0", port: port, debug: true, unitID: 1 });

serverTCP.on("socketError", function(err) {
    console.error("[Simulator] Socket Error:", err);
});

serverTCP.on("initialized", function() {
    console.log(`[Simulator] Modbus TCP Server listening on 0.0.0.0:${port}`);
});

// Update input registers randomly every 2 seconds to simulate telemetry
setInterval(() => {
    for (let i = 0; i < 10; i++) {
        inputRegisters[i] = Math.floor(Math.random() * 100);
    }
}, 2000);
