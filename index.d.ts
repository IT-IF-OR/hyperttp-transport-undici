declare module "@hyperttp/types" {
    interface TransportCapabilityMap {
        /**
         * @ru Возможность работы с HTTP/1.1; доступность проверяется через supports().
         * @en HTTP/1.1 capability; availability is checked through supports().
         */
        "http/1.1": true;
        /**
         * @ru Возможность работы с HTTP/2; доступность зависит от роли и конфигурации транспорта.
         * @en HTTP/2 capability; availability depends on transport role and configuration.
         */
        "http/2": true;
    }
    interface HyperClientOptions {
        /** Prefer HTTP/2 transport selection for REST and gRPC without modifying global fetch. */
        http2?: boolean;
    }
}
export { UndiciTransport } from "./undici.js";
//# sourceMappingURL=index.d.ts.map