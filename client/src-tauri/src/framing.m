// 本机 Vision 只接收内存像素，返回人脸位置或单帧灰度遮罩。
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <Vision/Vision.h>
#include <math.h>
#include <string.h>
#include <stdbool.h>

typedef void (*LycheeFaceReport)(void *, double, double, double, double);

bool lycheecut_detect_faces(const uint8_t *pixels, size_t length, size_t width, size_t height, void *context,
                            LycheeFaceReport report) {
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
            if (!provider || !gray)
                return false;
            image = CGImageCreate(width, height, 8, 8, width, gray, (CGBitmapInfo)kCGImageAlphaNone, provider,
                                  NULL, false, kCGRenderingIntentDefault);
            if (!image)
                return false;

            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image
                                                                                    options:@{}];
            VNDetectFaceRectanglesRequest *request = [VNDetectFaceRectanglesRequest new];
            if (![handler performRequests:@[ request ] error:NULL])
                return false;
            for (VNFaceObservation *face in request.results) {
                CGRect box = face.boundingBox;
                report(context, box.origin.x, box.origin.y, box.size.width, box.size.height);
            }
            return true;
        } @catch (NSException *exception) {
            // 不让框架异常越过 Rust 边界，也不记录可能包含画面信息的诊断。
            return false;
        } @finally {
            if (image)
                CGImageRelease(image);
            if (gray)
                CGColorSpaceRelease(gray);
            if (provider)
                CGDataProviderRelease(provider);
        }
    }
}

// 标签和人像为 8 位。前景精修遮罩也可能是 0..1 浮点数，不能按标签二值化。
static bool validPlane(CVPixelBufferRef buffer, size_t bytesPerPixel) {
    if (!buffer || CVPixelBufferIsPlanar(buffer))
        return false;
    size_t width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer);
    size_t stride = CVPixelBufferGetBytesPerRow(buffer);
    return width && height && width <= 4096 && height <= 4096 && stride >= width * bytesPerPixel &&
           stride <= CVPixelBufferGetDataSize(buffer) / height;
}

static double alphaAt(const uint8_t *row, size_t x, bool floating) {
    if (!floating)
        return row[x];
    float value;
    memcpy(&value, row + x * sizeof(value), sizeof(value));
    return 255.0 * fmin(1.0, fmax(0.0, value));
}

// 按像素中心插值到原帧，逐行跳过 CoreVideo 的对齐填充。
static bool copyAlpha(CVPixelBufferRef mask, uint8_t *alpha, size_t width, size_t height) {
    if (!mask)
        return false;
    OSType format = CVPixelBufferGetPixelFormatType(mask);
    bool floating = format == kCVPixelFormatType_OneComponent32Float;
    if ((!floating && format != kCVPixelFormatType_OneComponent8) ||
        !validPlane(mask, floating ? sizeof(float) : 1) ||
        CVPixelBufferLockBaseAddress(mask, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess)
        return false;
    @try {
        const uint8_t *base = CVPixelBufferGetBaseAddress(mask);
        if (!base)
            return false;
        size_t cols = CVPixelBufferGetWidth(mask), rows = CVPixelBufferGetHeight(mask);
        size_t stride = CVPixelBufferGetBytesPerRow(mask);
        for (size_t y = 0; y < height; y++) {
            double sy = fmax(0, (y + 0.5) * rows / height - 0.5);
            size_t top = (size_t)sy, bottom = MIN(top + 1, rows - 1);
            const uint8_t *a = base + top * stride, *b = base + bottom * stride;
            for (size_t x = 0; x < width; x++) {
                double sx = fmax(0, (x + 0.5) * cols / width - 0.5);
                size_t left = (size_t)sx, right = MIN(left + 1, cols - 1);
                double dx = sx - left, dy = sy - top;
                double upper = alphaAt(a, left, floating) * (1 - dx) + alphaAt(a, right, floating) * dx;
                double lower = alphaAt(b, left, floating) * (1 - dx) + alphaAt(b, right, floating) * dx;
                alpha[y * width + x] = (uint8_t)lround(upper * (1 - dy) + lower * dy);
            }
        }
        return true;
    } @finally {
        CVPixelBufferUnlockBaseAddress(mask, kCVPixelBufferLock_ReadOnly);
    }
}

// 选框与标签图都从左上开始。一次扫描统计各实例与选框的交并比，0 为背景。
static bool selectInstance(VNInstanceMaskObservation *observation, CGRect region,
                           VNImageRequestHandler *handler, uint8_t *alpha, size_t width, size_t height)
    API_AVAILABLE(macos(14.0)) {
    CVPixelBufferRef labels = observation.instanceMask;
    NSIndexSet *instances = observation.allInstances;
    if (!instances.count || instances.lastIndex > UINT8_MAX || !validPlane(labels, 1) ||
        CVPixelBufferGetPixelFormatType(labels) != kCVPixelFormatType_OneComponent8 ||
        CVPixelBufferLockBaseAddress(labels, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess)
        return false;
    size_t area[256] = {0}, overlap[256] = {0};
    size_t cols = CVPixelBufferGetWidth(labels), rows = CVPixelBufferGetHeight(labels);
    size_t stride = CVPixelBufferGetBytesPerRow(labels);
    size_t left = floor(CGRectGetMinX(region) * cols), right = MIN(cols, ceil(CGRectGetMaxX(region) * cols));
    size_t top = floor(CGRectGetMinY(region) * rows), bottom = MIN(rows, ceil(CGRectGetMaxY(region) * rows));
    @try {
        const uint8_t *base = CVPixelBufferGetBaseAddress(labels);
        if (!base)
            return false;
        for (size_t y = 0; y < rows; y++) {
            const uint8_t *row = base + y * stride;
            for (size_t x = 0; x < cols; x++) {
                uint8_t label = row[x];
                area[label]++;
                if (x >= left && x < right && y >= top && y < bottom)
                    overlap[label]++;
            }
        }
    } @finally {
        CVPixelBufferUnlockBaseAddress(labels, kCVPixelBufferLock_ReadOnly);
    }
    size_t boxArea = (right - left) * (bottom - top);
    NSUInteger best = 0;
    double bestScore = 0;
    for (NSUInteger label = 1; label <= UINT8_MAX; label++) {
        if (!overlap[label] || ![instances containsIndex:label])
            continue;
        double score = (double)overlap[label] / (boxArea + area[label] - overlap[label]);
        if (score > bestScore) {
            bestScore = score;
            best = label;
        }
    }
    // 空索引集在 Vision 中可能代表全部实例。只对一个命中的实例生成全幅精修遮罩。
    if (!best)
        return false;
    CVPixelBufferRef scaled =
        [observation generateScaledMaskForImageForInstances:[NSIndexSet indexSetWithIndex:best]
                                         fromRequestHandler:handler
                                                      error:NULL];
    if (!scaled)
        return false;
    @try {
        return copyAlpha(scaled, alpha, width, height);
    } @finally {
        CVPixelBufferRelease(scaled);
    }
}

// 合并全部人像实例后由 Vision 做逐像素 alpha 精修。无实例是合法的全透明帧。
static bool personInstanceMask(VNImageRequestHandler *handler, uint8_t *alpha, size_t width, size_t height)
    API_AVAILABLE(macos(14.0)) {
    VNGeneratePersonInstanceMaskRequest *request = [VNGeneratePersonInstanceMaskRequest new];
    if (![handler performRequests:@[ request ] error:NULL])
        return false;
    NSArray<VNInstanceMaskObservation *> *results = request.results;
    if (results.count > 1)
        return false;
    VNInstanceMaskObservation *observation = results.firstObject;
    NSIndexSet *people = observation.allInstances;
    if (!results.count || !people.count) {
        memset(alpha, 0, width * height);
        return true;
    }
    CVPixelBufferRef refined = [observation generateScaledMaskForImageForInstances:people
                                                                fromRequestHandler:handler
                                                                             error:NULL];
    if (!refined)
        return false;
    @try {
        return copyAlpha(refined, alpha, width, height);
    } @finally {
        CVPixelBufferRelease(refined);
    }
}

static bool segmentFrame(NSData *rgba, size_t width, size_t height, CGRect region, uint8_t *alpha) {
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)rgba);
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGImageRef image = NULL;
    @try {
        if (!provider || !rgb)
            return false;
        image = CGImageCreate(width, height, 8, 32, width * 4, rgb,
                              (CGBitmapInfo)kCGImageAlphaLast | kCGBitmapByteOrder32Big, provider, NULL,
                              false, kCGRenderingIntentDefault);
        if (!image)
            return false;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        if (CGRectIsNull(region)) {
            if (@available(macOS 14.0, *)) {
                return personInstanceMask(handler, alpha, width, height);
            } else if (@available(macOS 12.0, *)) {
                VNGeneratePersonSegmentationRequest *request = [VNGeneratePersonSegmentationRequest new];
                request.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelAccurate;
                request.outputPixelFormat = kCVPixelFormatType_OneComponent8;
                if (![handler performRequests:@[ request ] error:NULL] || request.results.count != 1)
                    return false;
                return copyAlpha(request.results.firstObject.pixelBuffer, alpha, width, height);
            }
        } else if (@available(macOS 14.0, *)) {
            VNGenerateForegroundInstanceMaskRequest *request = [VNGenerateForegroundInstanceMaskRequest new];
            if (![handler performRequests:@[ request ] error:NULL] || request.results.count != 1)
                return false;
            return selectInstance(request.results.firstObject, region, handler, alpha, width, height);
        }
        return false;
    } @finally {
        if (image)
            CGImageRelease(image);
        if (rgb)
            CGColorSpaceRelease(rgb);
        if (provider)
            CGDataProviderRelease(provider);
    }
}

// 1 成功，0 无有效结果，-1 系统不支持，-2 超时，-3 上一帧仍在运行。
int32_t lycheecut_segment_subject(const uint8_t *pixels, size_t length, size_t width, size_t height,
                                  const double *bounds, uint8_t *alpha, size_t capacity) {
    if (!pixels || !alpha || width < 16 || width > 512 || height < 16 || height > 512 ||
        length != width * height * 4 || capacity != width * height)
        return 0;
    CGRect region;
    if (bounds) {
        if (@available(macOS 14.0, *)) {
            if (!(0 <= bounds[0] && bounds[0] < bounds[2] && bounds[2] <= 1 && 0 <= bounds[1] &&
                  bounds[1] < bounds[3] && bounds[3] <= 1))
                return 0;
            region = CGRectMake(bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]);
        } else {
            return -1;
        }
    } else if (@available(macOS 12.0, *)) {
        region = CGRectNull;
    } else {
        return -1;
    }
    @autoreleasepool {
        // 限制为一个在途请求。超时只停止等待，Vision 仍拥有独立的输入和输出，
        // 直至实际结束才释放名额。调用者返回后没有后台线程可访问 Rust 指针。
        static dispatch_once_t once;
        static dispatch_semaphore_t slot;
        dispatch_once(&once, ^{
          slot = dispatch_semaphore_create(1);
        });
        if (!slot)
            return 0;
        if (dispatch_semaphore_wait(slot, DISPATCH_TIME_NOW))
            return -3;
        bool submitted = false;
        @try {
            NSData *input = [NSData dataWithBytes:pixels length:length];
            NSMutableData *output = [NSMutableData dataWithLength:capacity];
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            if (!input || !output || !done)
                return 0;
            __block bool ok = false;
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
              @autoreleasepool {
                  @try {
                      ok = segmentFrame(input, width, height, region, output.mutableBytes);
                  } @catch (NSException *exception) {
                      ok = false;
                  } @finally {
                      dispatch_semaphore_signal(slot);
                      dispatch_semaphore_signal(done);
                  }
              }
            });
            submitted = true;
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC)))
                return -2;
            if (!ok)
                return 0;
            memcpy(alpha, output.bytes, capacity);
            return 1;
        } @catch (NSException *exception) {
            return 0;
        } @finally {
            if (!submitted)
                dispatch_semaphore_signal(slot);
        }
    }
}
