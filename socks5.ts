
import { ExtendStreamReader, utf8conv } from 'partic2/CodeRunner/jsutils2';
import { ArrayBufferConcat, assert } from 'partic2/jsutils1/base';

export enum SOCKS5AuthMethod {
    NO_AUTH = 0x00,
    GSSAPI = 0x01,
    USERNAME_PASSWORD = 0x02,
    NO_ACCEPTABLE_METHODS = 0xFF
}

export enum SOCKS5Command {
    CONNECT = 0x01,
    BIND = 0x02,
    UDP_ASSOCIATE = 0x03
}

export enum SOCKS5Reply {
    SUCCEEDED = 0x00,
    GENERAL_FAILURE = 0x01,
    CONNECTION_NOT_ALLOWED = 0x02,
    NETWORK_UNREACHABLE = 0x03,
    HOST_UNREACHABLE = 0x04,
    CONNECTION_REFUSED = 0x05,
    TTL_EXPIRED = 0x06,
    COMMAND_NOT_SUPPORTED = 0x07,
    ADDRESS_TYPE_NOT_SUPPORTED = 0x08
}

export enum SOCKS5AddressType {
    IPV4 = 0x01,
    DOMAIN_NAME = 0x03,
    IPV6 = 0x04
}

export interface Socks5Options {
    username?: string;
    password?: string;
    timeout?: number;
}

export class Socks5Client {
    private options: Socks5Options;
    private connected: boolean = false;
    private authenticated: boolean = false;

    public stream;

    constructor(stream: [ExtendStreamReader, WritableStreamDefaultWriter<Uint8Array>], options?: Socks5Options) {
        this.stream = stream;
        this.options = options??{};
    }

    private async negotiateAuth() {
        const methods: number[] = [SOCKS5AuthMethod.NO_AUTH];

        if (this.options.username && this.options.password) {
            methods.push(SOCKS5AuthMethod.USERNAME_PASSWORD);
        }

        const authPacket = new Uint8Array([
            0x05,                    // SOCKS version 5
            methods.length,          // Number of methods
            ...methods               // Supported methods
        ]);

        await this.stream[1].write(authPacket)

        let data = await this.stream[0].readForNBytes(2);
        const version = data[0];
        const method = data[1];
        assert(version === 0x05, 'Unsupported SOCKS version')
        assert(method !== SOCKS5AuthMethod.NO_ACCEPTABLE_METHODS, 'No acceptable authentication methods');
        if (method === SOCKS5AuthMethod.NO_AUTH) {
            this.authenticated = true;
        } else if (method === SOCKS5AuthMethod.USERNAME_PASSWORD) {
            assert(this.options.username!=undefined && this.options.password!=undefined)
            const username = utf8conv(this.options.username);
            const password = utf8conv(this.options.password);
            const packet=new Uint8Array(ArrayBufferConcat([new Uint8Array([1,username.length]),username,new Uint8Array([password.length]),password]))
            await this.stream[1].write(packet);
            let data = await this.stream[0].readForNBytes(1);
            assert(data[0]==0,'authentication failed');
            this.authenticated=true;
        } else {
            assert(false, 'Unsupported authentication method')
        }
    }

    public async connect(destination: string, port: number): Promise<void> {
        assert(!this.connected);
        if(!this.authenticated){
            await this.negotiateAuth();
        }
        await this.sendConnectRequest(destination,port);
        this.connected=true;
    }

    public async getConnectedTunnel(){
        assert(this.connected);
        return this.stream;
    }

    private async sendConnectRequest(destination: string, port: number): Promise<void> {
        let addressType: SOCKS5AddressType;
        let addressBuffer: Uint8Array;

        // Check if destination is an IPv4 address
        if (this.isIPv4(destination)) {
            addressType = SOCKS5AddressType.IPV4;
            addressBuffer = new Uint8Array(destination.split('.').map(Number));
        }
        // Check if destination is an IPv6 address
        else if (this.isIPv6(destination)) {
            addressType = SOCKS5AddressType.IPV6;
            addressBuffer = new Uint8Array(this.parseIPv6(destination));
        }
        // Assume it's a domain name
        else {
            addressType = SOCKS5AddressType.DOMAIN_NAME;
            let domainBin=utf8conv(destination);
            addressBuffer=new Uint8Array(ArrayBufferConcat([new Uint8Array([domainBin.length]),domainBin]))
        }

        // Create request packet
        const portBuffer = new Uint8Array(2);
        new DataView(portBuffer.buffer).setUint16(0, port, false);

        let requestPacket: Uint8Array;

        requestPacket = new Uint8Array(ArrayBufferConcat([
            new Uint8Array([0x05, SOCKS5Command.CONNECT, 0x00, addressType]),
            addressBuffer,
            portBuffer
        ]));

        await this.stream[1].write(requestPacket);
        let status=await this.stream[0].readForNBytes(4);
        assert(status[0]==5);
        assert(status[1]==0,'connect failed');
        switch(status[3]){
            case SOCKS5AddressType.IPV4:
                await this.stream[0].readForNBytes(6);
                break;
            case SOCKS5AddressType.IPV6:
                await this.stream[0].readForNBytes(18);
                break;
            default:
                assert(false,'Unknown bind address');
        }

    }

    private isIPv4(address: string): boolean {
        const ipv4Pattern = /^(\d{1,3}\.){3}\d{1,3}$/;
        if (!ipv4Pattern.test(address)) return false;

        const parts = address.split('.');
        return parts.every(part => {
            const num = parseInt(part, 10);
            return num >= 0 && num <= 255;
        });
    }

    private isIPv6(address: string): boolean {
        // Simplified IPv6 check
        return address.includes(':');
    }

    private parseIPv6(address: string): number[] {
        // Simplified IPv6 parsing - for production use a proper IPv6 parser
        const parts = address.split(':');
        const bytes: number[] = [];

        parts.forEach(part => {
            const hex = part.padStart(4, '0');
            bytes.push(parseInt(hex.substring(0, 2), 16));
            bytes.push(parseInt(hex.substring(2, 4), 16));
        });

        return bytes;
    }

    public isConnected(): boolean {
        return this.connected && this.authenticated;
    }
}

