// 只在当前线程同步检测本帧人脸矩形，不读写文件，也不向外传递图像对象。
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Vision/Vision.h>
#include <stdbool.h>

typedef void (*LycheeFaceReport)(void *, double, double, double, double);

bool lycheecut_detect_faces(const uint8_t *pixels, size_t length, size_t width, size_t height,
                            void *context, LycheeFaceReport report) {
    if (!pixels || !context || !report || width < 16 || width > 320 || height < 16 || height > 320 ||
        length != width * height) {
        return false;
    }

    @autoreleasepool {
        CGDataProviderRef provider = NULL;
        CGColorSpaceRef gray = NULL;
        CGImageRef image = NULL;
        @try {
            NSData *data = [NSData dataWithBytes:pixels length:length];
            provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
            gray = CGColorSpaceCreateDeviceGray();
            if (!provider || !gray) return false;
            image = CGImageCreate(width, height, 8, 8, width, gray, (CGBitmapInfo)kCGImageAlphaNone,
                                  provider, NULL, false, kCGRenderingIntentDefault);
            if (!image) return false;

            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image
                                                                                   options:@{}];
            VNDetectFaceRectanglesRequest *request = [VNDetectFaceRectanglesRequest new];
            if (![handler performRequests:@[request] error:NULL]) return false;
            for (VNFaceObservation *face in request.results) {
                CGRect box = face.boundingBox;
                report(context, box.origin.x, box.origin.y, box.size.width, box.size.height);
            }
            return true;
        } @catch (NSException *exception) {
            // 不让框架异常越过 Rust 边界，也不记录可能包含画面信息的诊断。
            return false;
        } @finally {
            if (image) CGImageRelease(image);
            if (gray) CGColorSpaceRelease(gray);
            if (provider) CGDataProviderRelease(provider);
        }
    }
}
