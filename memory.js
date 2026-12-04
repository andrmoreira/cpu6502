export class Memory {
    constructor() {
        this.ram = new Uint8Array(0x10000);
    }

    readb(addr) {
        addr &= 0xFFFF;
        return this.ram[addr];
    }

    writeb(addr, data) {
        addr &= 0xFFFF;
        data &= 0xFF;
        this.ram[addr] = data;
    }

    readw(addr) {
        return this.readb(addr) | (this.readb(addr + 1) << 8);
    }

    writew(addr, data) {
        this.writeb(addr, data & 0xFF);
        this.writeb(addr + 1, data >> 8);
    }
}
