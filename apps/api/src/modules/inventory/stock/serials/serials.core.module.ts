import { Module } from '@nestjs/common';

import { SerialRegisterService } from './serial-register.service';

// The serial register without the serial routes (P7 unit S24). The global InventoryPortsModule imports this module,
// so the worker gets the real register and no controller. Never add a controller or an HTTP module here.
@Module({
  providers: [SerialRegisterService],
  exports: [SerialRegisterService],
})
export class SerialsCoreModule {}
