// People lane (P7): the attendance import-expiry (H17) and calculation (H20) processors and schedulers. Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { Module } from '@nestjs/common';

@Module({})
export class AttendanceWorkerModule {}
