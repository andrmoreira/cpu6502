export class CPU6502 {
    constructor(memory) {
        this.mem=memory;

        // Registers
        this.A=0;
        this.X=0;
        this.Y=0;
        this.SP=0xFD; // stack pointer defaults to 0xFD
        this.PC=0;

        // Flags
        this.C=0;
        this.Z=0;
        this.I=1; // set interrupt disable flag
        this.D=0; // clear decimal mode
        this.B=0;
        this.V=0;
        this.N=0;

        // cycles left
        this.cycles=0;
        this.extraCycles=0;

        this.error=null; // debug
        this.jammed=false;

        this.initTable();
        this.cpuInit();
    }
    
    
    // --- Helpers ---

    updateZN(val) {
        // set Z and N according to the value
        this.Z = (val === 0)?1:0;
        this.N = (val & 0x80)?1:0;
    }
    pushStack(val) {
        // push value to stack, decrement stack pointer
        this.mem.writeb(0x0100 + this.SP, val & 0xFF);
        this.SP = (this.SP - 1) & 0xFF;
    }
    pullStack() {
        // increment stack pointer, pull value from stack
        this.SP = (this.SP + 1) & 0xFF;
        return this.mem.readb(0x0100 + this.SP);
    }
    doBranch(test, rel) {
        if (test) {
            // taken branch: 1 extra cycle
            this.extraCycles++;
            const oldPC = this.PC;
            this.PC = (this.PC + rel) & 0xFFFF;
            // taken branch across page: another extra cycle
            if ((oldPC >> 8) !== (this.PC >> 8)) {
                this.extraCycles++;
            }
        }
    }
    getStatusFlags(breakFlag=false) {
        let p=0;
        p |= (this.N << 7);
        p |= (this.V << 6);
        p |= (1 << 5); // Bit 5 is always 1 on the 6502
        p |= (breakFlag ? (1 << 4) : 0); // Flag B
        p |= (this.D << 3);
        p |= (this.I << 2);
        p |= (this.Z << 1);
        p |= (this.C << 0);
        return p;
    }


    // --- Addressing Modes ---
    
    // Immediate
    modeIMM() {
        const addr = this.PC;
        this.PC++;
        return addr;  
    }
    // Implied
    modeIMP() {
        return 0;
    }
    // Zero Page
    modeZP() {
        const addr = this.mem.readb(this.PC);
        this.PC++;
        return addr;
    }
    // Zero Page, X
    modeZPX() {
        const addr = (this.mem.readb(this.PC) + this.X) & 0xFF;
        this.PC++;
        return addr;
    }
    // Zero Page, Y
    modeZPY() {
        const addr = (this.mem.readb(this.PC) + this.Y) & 0xFF;
        this.PC++;
        return addr;
    }
    // Indirect
    modeIND() {
        const ptr = this.mem.readb(this.PC) |
            (this.mem.readb(this.PC+1) << 8);
        this.PC += 2;
        const lo = this.mem.readb(ptr);
        const hi = this.mem.readb((ptr & 0xFF00) | ((ptr + 1) & 0xFF));
        return (hi << 8) | lo;
    }
    // Indirect, X
    modeINDX() {
        let zp = (this.mem.readb(this.PC) + this.X) & 0xFF;
        this.PC++;
        const lo = this.mem.readb(zp);
        const hi = this.mem.readb((zp + 1) & 0xFF); // Wrap-around na zero page
        return (hi << 8) | lo;
    }
    // Indirect, Y
    modeINDY() {
        const zp = this.mem.readb(this.PC);
        this.PC++;
        const lo = this.mem.readb(zp);
        const hi = this.mem.readb((zp + 1) & 0xFF);
        const base = (hi << 8) | lo;
        this.baseAddr = base; 
        const finalAddr = (base + this.Y) & 0xFFFF;
        if ((base & 0xFF00) !== (finalAddr & 0xFF00)) {
            this.extraCycles=1;
        }
        return finalAddr;
    }
    // Absolute (16-bit)
    modeABS() {
        const lo = this.mem.readb(this.PC);
        const hi = this.mem.readb(this.PC+1);
        this.PC += 2;
        return (hi << 8) | lo;
    }
    // Absolute, X
    modeABSX() {
        const lo = this.mem.readb(this.PC);
        const hi = this.mem.readb(this.PC+1);
        this.PC += 2;
        const base = (hi << 8) | lo;
        this.baseAddr = base;
        const finalAddr = (base + this.X) & 0xFFFF;
        if ((base & 0xFF00) !== (finalAddr & 0xFF00)) {
            this.extraCycles=1;
        }
        return finalAddr;
    }
    // Absolute, Y
    modeABSY() {
        const lo = this.mem.readb(this.PC);
        const hi = this.mem.readb(this.PC+1);
        this.PC += 2;
        const base = (hi << 8) | lo;
        this.baseAddr = base;
        const finalAddr = (base + this.Y) & 0xFFFF;
        if ((base & 0xFF00) !== (finalAddr & 0xFF00)) {
            this.extraCycles=1;
        }
        return finalAddr;
    }
    // Relative
    modeREL() {
        let offset = this.mem.readb(this.PC);
        this.PC++;
        if (offset & 0x80) offset |= 0xFF00; // Sign extend
        return offset;
    }


    // --- Base Instructions ---
    
    adc(addr) {
        // Adds the value + C to A, sets C, V, Z and N
        const val = this.mem.readb(addr);
        if (this.D) {
            // BCD mode
            let lo = (this.A & 0x0F) + (val & 0x0F) + this.C;
            let carryLo = 0;
            if (lo > 9) { lo += 6; carryLo = 1; }
            let hi = (this.A >> 4) + (val >> 4) + carryLo;
            // Z from binary sum; N and V before high nibble adjustment
            const bin = (this.A + val + this.C) & 0xFF;
            const mid = ((hi << 4) | (lo & 0x0F)) & 0xFF;
            this.Z = (bin === 0)?1:0;
            this.N = (mid & 0x80)?1:0;
            this.V = ((~(this.A ^ val) & (this.A ^ mid) & 0x80) !== 0)?1:0;
            if (hi > 9) {
                hi += 6;
                this.C = 1;
            } else {
                this.C = 0;
            }
            this.A = ((hi << 4) | (lo & 0x0F)) & 0xFF;
            return;
        }
        const sum = this.A + val + this.C;
        this.C = (sum > 0xFF)?1:0;
        const res = sum & 0xFF;
        // Set overflow flag if result sign differs from both inputs due to signed overflow
        this.V = ((~(this.A ^ val) & (this.A ^ res) & 0x80) !== 0)?1:0;
        this.A = res;
        this.updateZN(this.A);
    }
    alr(addr) {
        // ANDs a with the value, then shifts A right 1, sets C, Z and N
        const val = this.mem.readb(addr);
        this.A &= val;
        this.C = (this.A & 0x01)?1:0;
        this.A = (this.A >> 1) & 0xFF;
        this.updateZN(this.A);
    }
    anc(addr) {
        // ANDs a with the value, sets Z and N, then sets C to N
        const val = this.mem.readb(addr);
        this.A &= val;
        this.updateZN(this.A);
        this.C = this.N;
    }
    and(addr) {
        // ANDs A with the value, set Z and N
        this.A &= this.mem.readb(addr);
        this.updateZN(this.A);
    }
    asl(addr) {
        // shifts a memory location left 1, set C, Z and N
        const val = this.mem.readb(addr);
        this.C = (val & 0x80)?1:0;
        const result = (val << 1) & 0xFF;
        this.mem.writeb(addr, result);
        this.updateZN(result);
    }
    bit(addr) {
        // bit test A with value, set N to b7, V to b6 and Z to result
        const val = this.mem.readb(addr);
        const result = this.A & val;
        this.Z = (result==0)?1:0;
        this.N = (val & 0x80)?1:0;
        this.V = (val & 0x40)?1:0;
    }
    cmp(addr) {
        // sets C, Z and N according to what A - value would do
        const val = this.mem.readb(addr);
        const result = (this.A - val) & 0xFF;
        this.C = (this.A >= val)?1:0;
        this.updateZN(result);
    }
    cpx(addr) {
        // sets C, Z and N according to what X - value would do
        const val = this.mem.readb(addr);
        const result = (this.X - val) & 0xFF;
        this.C = (this.X >= val)?1:0;
        this.updateZN(result);
    }
    cpy(addr) {
        // sets C, Z and N according to what Y - value would do
        const val = this.mem.readb(addr);
        const result = (this.Y - val) & 0xFF;
        this.C = (this.Y >= val)?1:0;
        this.updateZN(result);
    }
    dcp(addr) {
        // decrement a memory location, and sets C, Z and N to what A - result does
        this.dec(addr);
        this.cmp(addr);
    }
    dec(addr) {
        // decrements a memory location, set Z and N
        const val = this.mem.readb(addr);
        const result = (val - 1) & 0xFF;
        this.updateZN(result);
        this.mem.writeb(addr, result);
    }
    eor(addr) {
        // XORs A with the value, set Z and N
        this.A ^= this.mem.readb(addr);
        this.updateZN(this.A);
    }
    inc(addr) {
        // increments a memory location, set Z and N
        const result = (this.mem.readb(addr) + 1) & 0xFF;
        this.updateZN(result);
        this.mem.writeb(addr, result);
    }
    isc(addr) {
        // increments a memory location, and subtract it+!C from A, sets Z, N, V, C
        this.inc(addr);
        this.sbc(addr);
    }
    jam() {
        // Freeze CPU until reset
        this.jammed=true;
    }
    lax(addr) {
        // loads A and X with a value
        this.A = this.mem.readb(addr);
        this.X = this.A;
        this.updateZN(this.X);
    }
    lda(addr) {
        // loads a value in a, sets Z and N
        this.A = this.mem.readb(addr);
        this.updateZN(this.A);
    }
    ldx(addr) {
        // loads x value in x, sets Z and N
        this.X = this.mem.readb(addr);
        this.updateZN(this.X);
    }
    ldy(addr) {
        // loads a value in y, sets Z and N
        this.Y = this.mem.readb(addr);
        this.updateZN(this.Y);
    }
    lsr(addr) {
        // shifts a memory location right 1, set C, Z and N
        const val = this.mem.readb(addr);
        this.C = (val & 0x01) & 0xFF;
        const result = (val >> 1) & 0xFF;
        this.updateZN(result);
        this.mem.writeb(addr, result);
    }
    ora(addr) {
        // ORs A with the value, set Z and N
        this.A |= this.mem.readb(addr);
        this.updateZN(this.A);
    }
    rla(addr) {
        // rolls a memory location left 1, ANDs a with the result, sets N, Z and C
        this.rol(addr);
        this.and(addr);
    }
    rol(addr) {
        // rolls a memory location left 1, rolls C in, set C, Z and N
        const val = this.mem.readb(addr);
        const oldC = this.C;
        this.C = (val & 0x80)?1:0;
        const result = ((val << 1) | oldC) & 0xFF;
        this.updateZN(result);
        this.mem.writeb(addr, result);
    }
    ror(addr) {
        // rolls a memory location right 1, rolls C in, set C, Z and N
        const val = this.mem.readb(addr);
        const oldC = this.C;
        this.C = (val & 0x01)?1:0;
        const result = ((val >> 1) | (oldC << 7)) & 0xFF;
        this.updateZN(result);
        this.mem.writeb(addr, result);
    }
    rra(addr) {
        // rolls a memory location right 1, adds the result + C to A, sets N, Z, C and V
        this.ror(addr);
        this.adc(addr);
    }
    sax(addr) {
        // stores A ANDed with X to a memory location
        this.mem.writeb(addr, this.A & this.X);
    }
    sbc(addr) {
        // subtracts the value + !C from A, set C, V, Z and N
        const val = this.mem.readb(addr);
        if (this.D) {
            // BCD mode
            let lo = (this.A & 0x0F) - (val & 0x0F) - (1 - this.C);
            let borrow = 0;
            if (lo < 0) { lo -= 6; borrow = 1; }
            let hi = (this.A >> 4) - (val >> 4) - borrow;
            if (hi < 0) { hi -= 6; }
            // C, V, Z and N from binary sub
            const bin = this.A - val - (1 - this.C);
            const tmp = bin & 0xFF;
            this.C = (bin >= 0)?1:0;
            this.V = ((this.A ^ val) & (this.A ^ tmp) & 0x80)?1:0;
            this.updateZN(tmp);
            this.A = ((hi << 4) | (lo & 0x0F)) & 0xFF;
            return;
        }
        const tmp = this.A - val - (1 - this.C);
        this.C = (tmp >= 0)?1:0;
        const result = tmp & 0xFF;
        // Set overflow flag if signed overflow occurs during subtraction
        this.V = ((this.A ^ val) & (this.A ^ result) & 0x80)?1:0;
        this.A = result;
        this.updateZN(this.A);
    }
    sbx(addr) {
        // Sets X to (A & X) - value without borrow, updates C, Z, and N
        const val = this.mem.readb(addr);
        const tmp = this.A & this.X;
        this.C = (tmp >= val)?1:0;
        this.X = (tmp - val) & 0xFF;
        this.updateZN(this.X);
    }
    sha(addr) {
        // unstable, but this is the stable behavior
        let h = (this.baseAddr >> 8) & 0xFF;
        let tmp = this.A & this.X & ((h + 1) & 0xFF);
        this.mem.writeb(addr, tmp);
    }
    shx(addr) {
        // unstable, but this is the stable behavior
        let h = (this.baseAddr >> 8) & 0xFF;
        let tmp = this.X & ((h + 1) & 0xFF);
        this.mem.writeb(addr, tmp);
    }
    shy(addr) {
        // unstable, but this is the stable behavior
        let h = (this.baseAddr >> 8) & 0xFF;
        let tmp = this.Y & ((h + 1) & 0xFF);
        this.mem.writeb(addr, tmp);
    }
    slo(addr) {
        // shifts a memory location left 1, ORs a with the result, sets N, Z and C
        this.asl(addr);
        this.ora(addr);
    }
    sre(addr) {
        // shifts a memory location right 1, XORs A with the result, sets N, Z and C
        this.lsr(addr);
        this.eor(addr);
    }
    sta(addr) {
        // stores a to a memory location
        this.mem.writeb(addr, this.A);
    }
    stx(addr) {
        // stores x to x memory location
        this.mem.writeb(addr, this.X);
    }
    sty(addr) {
        // stores y to y memory location
        this.mem.writeb(addr, this.Y);
    }
    tas(addr) {
        // unstable, but this is the stable behavior
        let ax= this.A & this.X;
        this.SP = ax;
        let h = (this.baseAddr >> 8) & 0xFF;
        let tmp = ax & ((h + 1) & 0xFF);
        this.mem.writeb(addr, tmp);
    }

    // --- Instructions ---

    OP_UNKNOWN(opcode) {
        const hexOp = opcode
            .toString(16)
            .padStart(2, '0')
            .toUpperCase();
        const hexPC = (this.PC - 1)
            .toString(16)
            .padStart(4, '0')
            .toUpperCase();
        console.log(`Unknown opcode: 0x${hexOp} at PC: 0x${hexPC}`);
        this.error = `Unknown opcode: 0x${hexOp} at PC: 0x${hexPC}`;
        return 2;
    }
    // 0x00: BRK
    OP_BRK() {
        // break to irq handler
        const pushPC = (this.PC+1) & 0xFFFF;
        this.pushStack(pushPC >> 8);
        this.pushStack(pushPC & 0xFF);
        this.pushStack(this.getStatusFlags(true));
        this.I=1;
        const lo = this.mem.readb(0xFFFE);
        const hi = this.mem.readb(0xFFFF);
        this.PC = (hi << 8) | lo;
        return 7;
    }
    // 0x08: PHP
    OP_PHP() {
        // pushes the flags to the stack
        this.modeIMP();
        this.pushStack(this.getStatusFlags(true));
        return 3;
    }
    // 0x0A: ASL Accumulator
    OP_ASL_ACC() {
        // shifts A left 1, set C, Z and N
        this.modeIMP();
        this.C = (this.A & 0x80)?1:0;
        this.A = (this.A << 1) & 0xFF;
        this.updateZN(this.A);
        return 2;
    }
    // 0x10: BPL
    OP_BPL() {
        // branches if N is 0
        const offset = this.modeREL();
        this.doBranch(this.N==0, offset);
        return 2;
    }
    // 0x18: CLC
    OP_CLC() {
        // clear carry flag
        this.modeIMP();
        this.C = 0;
        return 2;
    }
    // 0x20: JSR Absolute
    OP_JSR_ABS() {
        // jump to subroutine
        const addr = this.modeABS();
        const pushPC = (this.PC - 1) & 0xFFFF;
        this.pushStack(pushPC >> 8);
        this.pushStack(pushPC & 0xFF);
        this.PC = addr;
        return 6;
    }
    // 0x28: PLP
    OP_PLP() {
        // pulls the processor status from the stack
        this.modeIMP();
        const val = this.pullStack();
        this.C = (val & 0x01)?1:0;
        this.Z = (val & 0x02)?1:0;
        this.I = (val & 0x04)?1:0;
        this.D = (val & 0x08)?1:0;
        this.V = (val & 0x40)?1:0;
        this.N = (val & 0x80)?1:0;
        return 4;
    }
    // 0x2A: ROL Accumulator
    OP_ROL_ACC() {
        // rolls A left 1, rolls C in, set C, Z and N
        this.modeIMP();
        const oldC = this.C;
        this.C = (this.A & 0x80)?1:0;
        this.A = ((this.A << 1) | oldC) & 0xFF;
        this.updateZN(this.A);
        return 2;
    }
    // 0x30: BMI
    OP_BMI() {
        // branches if N is 1
        const offset = this.modeREL();
        this.doBranch(this.N===1, offset);
        return 2;
    }
    // 0x38: SEC
    OP_SEC() {
        // set carry flag
        this.modeIMP();
        this.C=1;
        return 2;
    }
    // 0x40: RTI
    OP_RTI() {
        // return from interrupt
        this.modeIMP();
        const val = this.pullStack();
        this.C = (val & 0x01)?1:0;
        this.Z = (val & 0x02)?1:0;
        this.I = (val & 0x04)?1:0;
        this.D = (val & 0x08)?1:0;
        this.V = (val & 0x40)?1:0;
        this.N = (val & 0x80)?1:0;
        const lo = this.pullStack();
        const hi = this.pullStack();
        this.PC = (hi << 8) | lo;
        return 6;
    }
    // 0x48: PHA
    OP_PHA() {
        // pushes A to the stack
        this.modeIMP();
        this.pushStack(this.A);
        return 3;
    }
    // 0x4A: LSR Accumulator
    OP_LSR_ACC() {
        // shifts A right 1, set C, Z and N
        this.modeIMP();
        this.C = (this.A & 0x01);
        this.A = (this.A >> 1) & 0xFF;
        this.updateZN(this.A);
        return 2;
    }
    // 0x4C: JMP Absolute
    OP_JMP_ABS() {
        // jump to address
        this.PC = this.modeABS();
        return 3;
    }
    // 0x50: BVC
    OP_BVC() {
        // branches if V is 0
        const offset = this.modeREL();
        this.doBranch(this.V===0, offset);
        return 2;
    }
    // 0x58: CLI
    OP_CLI() {
        // clear interrupt flag
        this.modeIMP();
        this.I=0;
        return 2;
    }
    // 0x60: RTS
    OP_RTS() {
        // Return from Subroutine
        this.modeIMP();
        const lo = this.pullStack();
        const hi = this.pullStack();
        this.PC = (((hi << 8) | lo) + 1) & 0xFFFF;
        return 6;
    }
    // 0x68: PLA
    OP_PLA() {
        // pulls A from the stack, set Z and N according to the value
        this.modeIMP();
        this.A = this.pullStack();
        this.updateZN(this.A);
        return 4;
    }
    // 0x6A: ROR Acumulador
    OP_ROR_ACC() {
        // rolls A right 1, rolls C in, set C, Z and N
        this.modeIMP();
        const oldC = this.C;
        this.C = (this.A & 0x01)?1:0;
        this.A = ((this.A >> 1) | (oldC << 7)) & 0xFF;
        this.updateZN(this.A);
        return 2;
    }
    // 0x6C: JMP Indirect
    OP_JMP_IND() {
        // jump to indirect address
        this.PC = this.modeIND();
        return 5;
    }
    // 0x70: BVS
    OP_BVS() {
        // branches if V is 1
        const offset = this.modeREL();
        this.doBranch(this.V===1, offset);
        return 2;
    }
    // 0x78: SEI
    OP_SEI() {
        // set interrupt flag
        this.modeIMP();
        this.I=1;
        return 2;
    }
    // 0x88: DEY
    OP_DEY() {
        // decrements Y, set Z and N
        this.modeIMP();
        this.Y = (this.Y - 1) & 0xFF;
        this.updateZN(this.Y);
        return 2;
    }
    // 0x8A: TXA
    OP_TXA() {
        // transfers x to a, sets Z and N
        this.modeIMP();
        this.A = this.X;
        this.updateZN(this.A);
        return 2;
    }
    // 0x90: BCC
    OP_BCC() {
        // branches if C is 0
        const offset = this.modeREL();
        this.doBranch(this.C===0, offset);
        return 2;
    }
    // 0x98: TYA
    OP_TYA() {
        // transfers y to a, sets Z and
        this.modeIMP();
        this.A = this.Y;
        this.updateZN(this.A);
        return 2;
    }
    // 0x9A: TXS
    OP_TXS() {
        // transfers x to the stack pointer
        this.modeIMP();
        this.SP = this.X;
        return 2;
    }
    // 0xA8 TAY
    OP_TAY() {
        // transfers a to y, sets Z and N
        this.modeIMP();
        this.Y = this.A;
        this.updateZN(this.Y);
        return 2;
    }
    // 0xAA: TAX
    OP_TAX() {
        // transfers a to x, sets Z and N
        this.modeIMP();
        this.X = this.A;
        this.updateZN(this.X);
        return 2;
    }
    // 0xB0: BCS
    OP_BCS() {
        // branches if C is 1
        const offset = this.modeREL();
        this.doBranch(this.C===1, offset);
        return 2;
    }
    // 0xB8: CLV
    OP_CLV() {
        // clear overflow flag
        this.modeIMP();
        this.V=0;
        return 2;
    }
    // 0xBA: TSX
    OP_TSX() {
        // transfers the stack pointer to x, sets Z and N
        this.modeIMP();
        this.X = this.SP;
        this.updateZN(this.X);
        return 2;
    }
    // 0xC8: INY
    OP_INY() {
        // increments Y, set Z and N
        this.modeIMP();
        this.Y = (this.Y + 1) & 0xFF;
        this.updateZN(this.Y);
        return 2;
    }
    // 0xCA: DEX
    OP_DEX() {
        // decrements X, set Z and N
        this.modeIMP();
        this.X = (this.X - 1) & 0xFF;
        this.updateZN(this.X);
        return 2;
    }
    // 0xD0: BNE
    OP_BNE() {
        // branches if Z is 0
        const offset = this.modeREL();
        this.doBranch(this.Z===0, offset);
        return 2;
    }
    // 0xD8: CLD
    OP_CLD() {
        // clear decimal flag
        this.modeIMP();
        this.D=0;
        return 2;
    }
    // 0xE8: INX
    OP_INX() {
        // increments X, set Z and N
        this.modeIMP();
        this.X = (this.X + 1) & 0xFF;
        this.updateZN(this.X);
        return 2;
    }
    // 0xEA: NOP
    OP_NOP() {
        // No Operation
        return 2;
    }
    // 0xF0: BEQ
    OP_BEQ() {
        // branches if Z is 1
        const offset = this.modeREL();
        this.doBranch(this.Z===1, offset);
       return 2;
    }
    // 0xF8: SED
    OP_SED() {
        // set decimal flag
        this.modeIMP();
        this.D=1;
        return 2;
    }


    // --- Opcode Table ---
    
    initTable() {
        this.table = new Array(256);

        for (let i=0; i<256; i++) {
            this.table[i] = {
                name: "unknown",
                cycles: 2,
                exec: () => this.OP_UNKNOWN(i)
            };
        }
        
        const op = (code, name, cycles, modeFn, instFn) => {
            this.table[code] = {
                name,
                cycles,
                exec: () => {
                    this.extraCycles=0;
                    // Exec with addressing mode
                    if (instFn) {
                        const addr = modeFn.call(this);
                        if (instFn === this.sta ||
                                instFn === this.stx ||
                                instFn === this.sty ||
                                instFn === this.sha ||
                                instFn === this.shx ||
                                instFn === this.shy ||
                                instFn === this.tas ||
                                instFn === this.dcp ||
                                instFn === this.slo ||
                                instFn === this.inc ||
                                instFn === this.dec ||
                                instFn === this.asl ||
                                instFn === this.lsr ||
                                instFn === this.rol ||
                                instFn === this.ror) {
                            this.extraCycles = 0;
                        }
                        instFn.call(this, addr);
                        return cycles + this.extraCycles;
                    } else {
                        // Exec direct
                        modeFn.call(this);
                        return cycles + this.extraCycles;
                    }
                }
            };
        }
        
        // --- Other Instructions ---
        op(0x00, "BRK", 7, () => this.OP_BRK());
        op(0x08, "PHP", 3, () => this.OP_PHP());
        op(0x0A, "ASL_ACC", 2, () => this.OP_ASL_ACC());
        op(0x10, "BPL", 2, () => this.OP_BPL());
        op(0x18, "CLC", 2, () => this.OP_CLC());
        op(0x20, "JSR_ABS", 6, () => this.OP_JSR_ABS());
        op(0x28, "PLP", 4, () => this.OP_PLP());
        op(0x2A, "ROL_ACC", 2, () => this.OP_ROL_ACC());
        op(0x30, "BMI", 2, () => this.OP_BMI());
        op(0x38, "SEC", 2, () => this.OP_SEC());
        op(0x40, "RTI", 6, () => this.OP_RTI());
        op(0x48, "PHA", 3, () => this.OP_PHA());
        op(0x4A, "LSR_ACC", 2, () => this.OP_LSR_ACC());
        op(0x4C, "JMP_ABS", 3, () => this.OP_JMP_ABS());
        op(0x50, "BVC", 2, () => this.OP_BVC());
        op(0x58, "CLI", 2, () => this.OP_CLI());
        op(0x60, "RTS", 6, () => this.OP_RTS());
        op(0x68, "PLA", 4, () => this.OP_PLA());
        op(0x6A, "ROR_ACC", 2, () => this.OP_ROR_ACC());
        op(0x6C, "JMP_IND", 5, () => this.OP_JMP_IND());
        op(0x70, "BVS", 2, () => this.OP_BVS());
        op(0x78, "SEI", 2, () => this.OP_SEI());
        op(0x88, "DEY", 2, () => this.OP_DEY());
        op(0x8A, "TXA", 2, () => this.OP_TXA());
        op(0x90, "BCC", 2, () => this.OP_BCC());
        op(0x98, "TYA", 2, () => this.OP_TYA());
        op(0x9A, "TXS", 2, () => this.OP_TXS());
        op(0xA8, "TAY", 2, () => this.OP_TAY());
        op(0xAA, "TAX", 2, () => this.OP_TAX());
        op(0xB0, "BCS", 2, () => this.OP_BCS());
        op(0xB8, "CLV", 2, () => this.OP_CLV());
        op(0xBA, "TSX", 2, () => this.OP_TSX());
        op(0xC8, "INY", 2, () => this.OP_INY());
        op(0xCA, "DEX", 2, () => this.OP_DEX());
        op(0xD0, "BNE", 2, () => this.OP_BNE());
        op(0xD8, "CLD", 2, () => this.OP_CLD());
        op(0xE8, "INX", 2, () => this.OP_INX());
        op(0xEA, "NOP", 2, () => this.OP_NOP());
        op(0xF0, "BEQ", 2, () => this.OP_BEQ());
        op(0xF8, "SED", 2, () => this.OP_SED());
        // --- ADC Instructions ---
        op(0x69, "ADC_IMM", 2, this.modeIMM, this.adc);
        op(0x65, "ADC_ZP", 3, this.modeZP, this.adc);
        op(0x75, "ADC_ZPX", 4, this.modeZPX, this.adc);
        op(0x6D, "ADC_ABS", 4, this.modeABS, this.adc);
        op(0x79, "ADC_ABSY", 4, this.modeABSY, this.adc);
        op(0x7D, "ADC_ABSX", 4, this.modeABSX, this.adc);
        op(0x61, "ADC_INDX", 6, this.modeINDX, this.adc);
        op(0x71, "ADC_INDY", 5, this.modeINDY, this.adc);
        // --- AND Instructions ---
        op(0x29, "AND_IMM", 2, this.modeIMM, this.and);
        op(0x25, "AND_ZP", 3, this.modeZP, this.and);
        op(0x35, "AND_ZPX", 4, this.modeZPX, this.and);
        op(0x2D, "AND_ABS", 4, this.modeABS, this.and);
        op(0x3D, "AND_ABSX", 4, this.modeABSX, this.and);
        op(0x39, "AND_ABSY", 4, this.modeABSY, this.and);
        op(0x21, "AND_INDX", 6, this.modeINDX, this.and);
        op(0x31, "AND_INDY", 5, this.modeINDY, this.and);
        // --- ASL Instructions ---
        op(0x06, "ASL_ZP", 5, this.modeZP, this.asl);
        op(0x16, "ASL_ZPX", 6, this.modeZPX, this.asl);
        op(0x0E, "ASL_ABS", 6, this.modeABS, this.asl);
        op(0x1E, "ASL_ABSX",7, this.modeABSX, this.asl);
        // --- BIT Instructions ---
        op(0x24, "BIT_ZP", 3, this.modeZP, this.bit);
        op(0x2C, "BIT_ABS", 4, this.modeABS, this.bit);
        // --- CMP Instructions ---
        op(0xC9, "CMP_IMM", 2, this.modeIMM, this.cmp);
        op(0xC5, "CMP_ZP", 3, this.modeZP, this.cmp);
        op(0xD5, "CMP_ZPX", 4, this.modeZPX, this.cmp);
        op(0xCD, "CMP_ABS", 4, this.modeABS, this.cmp);
        op(0xDD, "CMP_ABSX", 4, this.modeABSX, this.cmp);
        op(0xD9, "CMP_ABSY", 4, this.modeABSY, this.cmp);
        op(0xC1, "CMP_INDX", 6, this.modeINDX, this.cmp);
        op(0xD1, "CMP_INDY", 5, this.modeINDY, this.cmp);
        // --- CPX Instructions ---
        op(0xE0, "CPX_IMM", 2, this.modeIMM, this.cpx);
        op(0xE4, "CPX_ZP", 3, this.modeZP, this.cpx);
        op(0xEC, "CPX_ABS", 4, this.modeABS, this.cpx);
        // --- CPY Instructions ---
        op(0xC0, "CPY_IMM", 2, this.modeIMM, this.cpy);
        op(0xC4, "CPY_ZP", 3, this.modeZP, this.cpy);
        op(0xCC, "CPY_ABS", 4, this.modeABS, this.cpy);
        // --- DEC Instructions ---
        op(0xC6, "DEC_ZP", 5, this.modeZP, this.dec);
        op(0xD6, "DEC_ZPX", 6, this.modeZPX, this.dec);
        op(0xCE, "DEC_ABS", 6, this.modeABS, this.dec);
        op(0xDE, "DEC_ABSX", 7, this.modeABSX, this.dec);
        // --- EOR Instructions ---
        op(0x41, "EOR_INDX", 6, this.modeINDX, this.eor);
        op(0x45, "EOR_ZP", 3, this.modeZP, this.eor);
        op(0x49, "EOR_IMM", 2, this.modeIMM, this.eor);
        op(0x4D, "EOR_ABS", 4, this.modeABS, this.eor);
        op(0x51, "EOR_INDY", 5, this.modeINDY, this.eor);
        op(0x55, "EOR_ZPX", 4, this.modeZPX, this.eor);
        op(0x59, "EOR_ABSY", 4, this.modeABSY, this.eor);
        op(0x5D, "EOR_ABSX", 4, this.modeABSX, this.eor);
        // --- INC Instructions ---
        op(0xE6, "INC_ZP", 5, this.modeZP, this.inc);
        op(0xF6, "INC_ZPX", 6, this.modeZPX, this.inc);
        op(0xEE, "INC_ABS", 6, this.modeABS, this.inc);
        op(0xFE, "INC_ABSX", 7, this.modeABSX, this.inc);
        // --- LDA Instructions ---
        op(0xA9, "LDA_IMM", 2, this.modeIMM, this.lda);
        op(0xA5, "LDA_ZP", 3, this.modeZP, this.lda);
        op(0xB5, "LDA_ZPX", 4, this.modeZPX, this.lda);
        op(0xAD, "LDA_ABS", 4, this.modeABS, this.lda);
        op(0xBD, "LDA_ABSX", 4, this.modeABSX, this.lda);
        op(0xB9, "LDA_ABSY", 4, this.modeABSY, this.lda);
        op(0xA1, "LDA_INDX", 6, this.modeINDX, this.lda);
        op(0xB1, "LDA_INDY", 5, this.modeINDY, this.lda);
        // --- LDX Instructions ---
        op(0xA2, "LDX_IMM", 2, this.modeIMM, this.ldx);
        op(0xA6, "LDX_ZP", 3, this.modeZP, this.ldx);
        op(0xB6, "LDX_ZPY", 4, this.modeZPY, this.ldx);
        op(0xAE, "LDX_ABS", 4, this.modeABS, this.ldx);
        op(0xBE, "LDX_ABSY", 4, this.modeABSY, this.ldx);
        // --- LDY Instructions ---
        op(0xA0, "LDY_IMM", 2, this.modeIMM, this.ldy);
        op(0xA4, "LDY_ZP", 3, this.modeZP, this.ldy);
        op(0xB4, "LDY_ZPX", 4, this.modeZPX, this.ldy);
        op(0xAC, "LDY_ABS", 4, this.modeABS, this.ldy);
        op(0xBC, "LDY_ABSX", 4, this.modeABSX, this.ldy);
        // --- LSR Instructions ---
        op(0x46, "LSR_ZP", 5, this.modeZP, this.lsr);
        op(0x56, "LSR_ZPX", 6, this.modeZPX, this.lsr);
        op(0x4E, "LSR_ABS", 6, this.modeABS, this.lsr);
        op(0x5E, "LSR_ABSX", 7, this.modeABSX, this.lsr);
        // --- ORA Instructions ---
        op(0x09, "ORA_IMM", 2, this.modeIMM, this.ora);
        op(0x05, "ORA_ZP", 3, this.modeZP, this.ora);
        op(0x0D, "ORA_ABS", 4, this.modeABS, this.ora);
        op(0x01, "ORA_INDX", 6, this.modeINDX, this.ora);
        op(0x11, "ORA_INDY", 5, this.modeINDY, this.ora);
        op(0x15, "ORA_ZPX", 4, this.modeZPX, this.ora);
        op(0x19, "ORA_ABSY", 4, this.modeABSY, this.ora);
        op(0x1D, "ORA_ABSX", 4, this.modeABSX, this.ora);
        // --- ROL Instructions ---
        op(0x26, "ROL_ZP", 5, this.modeZP, this.rol);
        op(0x36, "ROL_ZPX", 6, this.modeZPX, this.rol);
        op(0x2E, "ROL_ABS", 6, this.modeABS, this.rol);
        op(0x3E, "ROL_ABSX", 7, this.modeABSX, this.rol);
        // --- ROR Instructions ---
        op(0x66, "ROR_ZP", 5, this.modeZP, this.ror);
        op(0x76, "ROR_ZPX", 6, this.modeZPX, this.ror);
        op(0x6E, "ROR_ABS", 6, this.modeABS, this.ror);
        op(0x7E, "ROR_ABSX", 7, this.modeABSX, this.ror);
        // --- SBC Instructions ---
        op(0xE9, "SBC_IMM", 2, this.modeIMM, this.sbc);
        op(0xE5, "SBC_ZP", 3, this.modeZP, this.sbc);
        op(0xF5, "SBC_ZPX", 4, this.modeZPX, this.sbc);
        op(0xED, "SBC_ABS", 4, this.modeABS, this.sbc);
        op(0xFD, "SBC_ABSX", 4, this.modeABSX, this.sbc);
        op(0xF9, "SBC_ABSY", 4, this.modeABSY, this.sbc);
        op(0xE1, "SBC_INDX", 6, this.modeINDX, this.sbc);
        op(0xF1, "SBC_INDY", 5, this.modeINDY, this.sbc);
        // --- STA Instructions ---
        op(0x81, "STA_INDX", 6, this.modeINDX, this.sta);
        op(0x91, "STA_INDY", 6, this.modeINDY, this.sta);
        op(0x85, "STA_ZP", 3, this.modeZP, this.sta);
        op(0x95, "STA_ZPX", 4, this.modeZPX, this.sta);
        op(0x8D, "STA_ABS", 4, this.modeABS, this.sta);
        op(0x9D, "STA_ABSX", 5, this.modeABSX, this.sta);
        op(0x99, "STA_ABSY", 5, this.modeABSY, this.sta);
        // --- STX Instructions ---
        op(0x86, "STX_ZP", 3, this.modeZP, this.stx);
        op(0x96, "STX_ZPY", 4, this.modeZPY, this.stx);
        op(0x8E, "STX_ABS", 4, this.modeABS, this.stx);
        // --- STY Instructions ---
        op(0x84, "STY_ZP", 3, this.modeZP, this.sty);
        op(0x94, "STY_ZPX", 4, this.modeZPX, this.sty);
        op(0x8C, "STY_ABS", 4, this.modeABS, this.sty);
        // --- Undocumented Opcodes ---
        // ALR (ASR)
        op(0x4B, "ALR_IMM", 2, this.modeIMM, this.alr);
        // ANC/ANC (ANC2)
        op(0x0B, "ANC_IMM", 2, this.modeIMM, this.anc);
        op(0x2B, "ANC_IMM", 2, this.modeIMM, this.anc);
        // DCP (DCM)
        op(0xC7, "DCP_ZP", 5, this.modeZP, this.dcp);
        op(0xD7, "DCP_ZPX", 6, this.modeZPX, this.dcp);
        op(0xCF, "DCP_ABS", 6, this.modeABS, this.dcp);
        op(0xDF, "DCP_ABSX", 7, this.modeABSX, this.dcp);
        op(0xDB, "DCP_ABSY", 7, this.modeABSY, this.dcp);
        op(0xC3, "DCP_INDX", 8, this.modeINDX, this.dcp);
        op(0xD3, "DCP_INDY", 8, this.modeINDY, this.dcp);
        // ISC (ISB, INS)
        op(0xE7, "ISC_ZP", 5, this.modeZP, this.isc);
        op(0xF7, "ISC_ZPX", 6, this.modeZPX, this.isc);
        op(0xEF, "ISC_ABS", 6, this.modeABS, this.isc);
        op(0xFF, "ISC_ABSX", 7, this.modeABSX, this.isc);
        op(0xFB, "ISC_ABSY", 7, this.modeABSY, this.isc);
        op(0xE3, "ISC_INDX", 8, this.modeINDX, this.isc);
        op(0xF3, "ISC_INDY", 8, this.modeINDY, this.isc);
        // JAM (KIL, HLT)
        op(0x02, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x12, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x22, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x32, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x42, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x52, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x62, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x72, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0x92, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0xB2, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0xD2, "JAM_IMP", 1, this.modeIMP, this.jam);
        op(0xF2, "JAM_IMP", 1, this.modeIMP, this.jam);
        // LAX
        op(0xA7, "LAX_ZP", 3, this.modeZP, this.lax);
        op(0xB7, "LAX_ZPY", 4, this.modeZPY, this.lax);
        op(0xAF, "LAX_ABS", 4, this.modeABS, this.lax);
        op(0xBF, "LAX_ABSY", 4, this.modeABSY, this.lax);
        op(0xA3, "LAX_INDX", 6, this.modeINDX, this.lax);
        op(0xB3, "LAX_INDY", 5, this.modeINDY, this.lax);
        // NOPs
        op(0x1A, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0x3A, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0x5A, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0x7A, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0xDA, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0xFA, "NOP_IMP", 2, this.modeIMP, this.OP_NOP);
        op(0x80, "NOP_IMM", 2, this.modeIMM, this.OP_NOP);
        op(0x82, "NOP_IMM", 2, this.modeIMM, this.OP_NOP);
        op(0x89, "NOP_IMM", 2, this.modeIMM, this.OP_NOP);
        op(0xC2, "NOP_IMM", 2, this.modeIMM, this.OP_NOP);
        op(0xE2, "NOP_IMM", 2, this.modeIMM, this.OP_NOP);
        op(0x04, "NOP_ZP", 3, this.modeZP, this.OP_NOP);
        op(0x44, "NOP_ZP", 3, this.modeZP, this.OP_NOP);
        op(0x64, "NOP_ZP", 3, this.modeZP, this.OP_NOP);
        op(0x14, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0x34, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0x54, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0x74, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0xD4, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0xF4, "NOP_ZPX", 4, this.modeZPX, this.OP_NOP);
        op(0x0C, "NOP_ABS", 4, this.modeABS, this.OP_NOP);
        op(0x1C, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        op(0x3C, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        op(0x5C, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        op(0x7C, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        op(0xDC, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        op(0xFC, "NOP_ABSX", 4, this.modeABSX, this.OP_NOP);
        // RLA
        op(0x27, "RLA_ZP", 5, this.modeZP, this.rla);
        op(0x37, "RLA_ZPX", 6, this.modeZPX, this.rla);
        op(0x2F, "RLA_ABS", 6, this.modeABS, this.rla);
        op(0x3F, "RLA_ABSX", 7, this.modeABSX, this.rla);
        op(0x3B, "RLA_ABSY", 7, this.modeABSY, this.rla);
        op(0x23, "RLA_INDX", 8, this.modeINDX, this.rla);
        op(0x33, "RLA_INDY", 8, this.modeINDY, this.rla);
        // RRA
        op(0x67, "RRA_ZP", 5, this.modeZP, this.rra);
        op(0x77, "RRA_ZPX", 6, this.modeZPX, this.rra);
        op(0x6F, "RRA_ABS", 6, this.modeABS, this.rra);
        op(0x7F, "RRA_ABSX", 7, this.modeABSX, this.rra);
        op(0x7B, "RRA_ABSY", 7, this.modeABSY, this.rra);
        op(0x63, "RRA_INDX", 8, this.modeINDX, this.rra);
        op(0x73, "RRA_INDY", 8, this.modeINDY, this.rra);
        // SAX (AXS, AAX)
        op(0x87, "SAX_ZP", 3, this.modeZP, this.sax);
        op(0x97, "SAX_ZPY", 4, this.modeZPY, this.sax);
        op(0x8F, "SAX_ABS", 4, this.modeABS, this.sax);
        op(0x83, "SAX_INDX", 6, this.modeINDX, this.sax);
        // USBC (SBC)
        op(0xEB, "SBC_IMM", 2, this.modeIMM, this.sbc);
        // SBX (AXS, SAX)
        op(0xCB, "SBX_IMM", 2, this.modeIMM, this.sbx);
        // SHA (AHX, AXA)
        op(0x9F, "SHA_ABSY", 5, this.modeABSY, this.sha);
        op(0x93, "SHA_INDY", 6, this.modeINDY, this.sha);
        // SHX (A11, SXA, XAS)
        op(0x9E, "SHX_ABSY", 5, this.modeABSY, this.shx);
        // SHY (A11, SYA, SAY)
        op(0x9C, "SHY_ABSX", 5, this.modeABSX, this.shy);
        // SLO (ASO)
        op(0x07, "SLO_ZP", 5, this.modeZP, this.slo);
        op(0x17, "SLO_ZPX", 6, this.modeZPX, this.slo);
        op(0x0F, "SLO_ABS", 6, this.modeABS, this.slo);
        op(0x1F, "SLO_ABSX", 7, this.modeABSX, this.slo);
        op(0x1B, "SLO_ABSY", 7, this.modeABSY, this.slo);
        op(0x03, "SLO_INDX", 8, this.modeINDX, this.slo);
        op(0x13, "SLO_INDY", 8, this.modeINDY, this.slo);
        // SRE (LSE)
        op(0x47, "SRE_ZP", 5, this.modeZP, this.sre);
        op(0x57, "SRE_ZPX", 6, this.modeZPX, this.sre);
        op(0x4F, "SRE_ABS", 6, this.modeABS, this.sre);
        op(0x5F, "SRE_ABSX", 7, this.modeABSX, this.sre);
        op(0x5B, "SRE_ABSY", 7, this.modeABSY, this.sre);
        op(0x43, "SRE_INDX", 8, this.modeINDX, this.sre);
        op(0x53, "SRE_INDY", 8, this.modeINDY, this.sre);
        // TAS (XAS, SHS)
        op(0x9B, "TAS_ABSY", 5, this.modeABSY, this.tas);
    }


    // --- CPU Control ---

    cpuInit() {
        console.log("CPU6502 initialized");
        this.cpuReset();
    }

    cpuReset() {
        // read the reset vector into PC
        if (typeof this.mem.readw === 'function') {
            this.PC=this.mem.readw(0xFFFC);
        } else {
            this.PC=this.mem.readb(0xFFFC) | (this.mem.readb(0xFFFD) << 8);
        }
        
        this.A=0;
        this.X=0;
        this.Y=0;
        this.SP=0xFD;
        this.C=0; 
        this.Z=0; 
        this.I=1;
        this.D=0; 
        this.B=0; 
        this.V=0; 
        this.N=0;
        this.cycles=7;
        this.error=null;
        this.jammed=false;
    }

    // Execute one instruction
    cpuStep() {
        if (this.jammed) return;
        const op = this.mem.readb(this.PC++);
        const instruction = this.table[op];
        const cycles = instruction.exec();
        this.cycles += cycles;
        return cycles;
    }
}