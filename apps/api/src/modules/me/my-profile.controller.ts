// The caller's own profile (PROD-U34). The caller acts only on themselves: who they are comes from the verified
// request context, never from the path or body. See MyProfileService for the rules.
//   GET /v1/me/profile        -> MyProfile
//   PUT /v1/me/profile/name   -> MyProfile, after ZITADEL and the shown name here took the new name
import type { MyProfile } from '@bos/contracts';
import { Body, Controller, Get, Put } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { MyProfileService } from './my-profile.service';

@AnyAuthenticated()
@Controller('v1/me/profile')
export class MyProfileController {
  constructor(private readonly profile: MyProfileService) {}

  @Get()
  get(): Promise<MyProfile> {
    return this.profile.get();
  }

  @Put('name')
  updateName(@Body() body: unknown): Promise<MyProfile> {
    return this.profile.updateName(body);
  }
}
