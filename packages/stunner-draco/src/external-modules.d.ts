declare module '@gltf-transform/core' {
  export class WebIO {
    registerExtensions(extensions: unknown[]): this;
    registerDependencies(dependencies: Record<string, unknown>): this;
    read(uri: string): Promise<{
      getRoot(): {
        listExtensionsUsed(): Array<{ extensionName: string; dispose(): void }>;
        listExtensionsRequired(): Array<{ extensionName: string; dispose(): void }>;
      };
    }>;
    readBinary(data: Uint8Array): Promise<{
      getRoot(): {
        listExtensionsUsed(): Array<{ extensionName: string; dispose(): void }>;
        listExtensionsRequired(): Array<{ extensionName: string; dispose(): void }>;
      };
    }>;
    writeBinary(document: unknown): Promise<Uint8Array>;
  }
}

declare module '@gltf-transform/extensions' {
  export const KHRDracoMeshCompression: unknown;
}

declare module 'draco3dgltf' {
  type DracoModuleOptions = {
    locateFile?: (path: string) => string;
  };

  const draco3d: {
    createDecoderModule(options?: DracoModuleOptions): Promise<unknown>;
  };
  export default draco3d;
}

declare module 'draco3dgltf/draco_decoder_gltf.wasm?url' {
  const url: string;
  export default url;
}
