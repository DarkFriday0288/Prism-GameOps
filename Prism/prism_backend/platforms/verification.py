"""Public verification interface shared by all platform uploaders."""
import asyncio
import os

if os.getenv("PRISM_LOCAL_STUDIO") == "1":
    from .verification_studio import StudioVerificationManager as VerificationManager

    verification_manager = VerificationManager()
else:
    from .verification_shared import VerificationManager, verification_manager

async def open_request(manager, *args, **kwargs):
    if getattr(manager, "local_only", False) is not True:
        return manager.request_verification(*args, **kwargs)
    # If a browser closes while a background thread prepares a key/request,
    # consume the result and remove it instead of leaving a phantom prompt.
    creation = asyncio.create_task(asyncio.to_thread(manager.request_verification, *args, **kwargs))
    try:
        return await asyncio.shield(creation)
    except asyncio.CancelledError:
        event = await creation
        await asyncio.to_thread(manager.cleanup_queue, event["id"])
        raise


__all__ = ["VerificationManager", "verification_manager", "open_request"]
