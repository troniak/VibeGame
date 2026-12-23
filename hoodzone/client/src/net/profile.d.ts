import type {ProfileReceipt} from '../../../shared/src/protocol';
declare global {interface Window {VibeProfile?:{ready:Promise<unknown>;token:string;claim(receipt:ProfileReceipt):void}}}
export {};
