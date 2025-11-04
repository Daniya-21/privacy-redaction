const fileInput = document.getElementById("fileInput");
const preview = document.getElementById("preview");
const outputImage = document.getElementById("outputImage");
const loading = document.getElementById("loading");
const canvas = document.getElementById("canvas");
const detectBtn = document.getElementById("detectBtn");
const downloadBtn = document.getElementById("downloadBtn");
const ctx = canvas.getContext("2d");

let uploadedImage;
let tesseractLoaded = false;

// Initialize Tesseract
Tesseract.createWorker('eng').then(worker => {
    window.ocrWorker = worker;
    tesseractLoaded = true;
    loading.textContent = "✅ Ready to process images...";
    console.log("Tesseract loaded successfully");
}).catch(error => {
    console.error("Tesseract loading failed:", error);
    loading.textContent = "❌ OCR engine failed to load. Please refresh the page.";
});

fileInput.addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    
    loading.textContent = "⏳ Loading image...";
    
    const reader = new FileReader();
    reader.onload = ev => {
        preview.src = ev.target.result;
        preview.style.display = 'block';
        uploadedImage = new Image();
        uploadedImage.onload = () => {
            canvas.width = uploadedImage.width;
            canvas.height = uploadedImage.height;
            ctx.drawImage(uploadedImage, 0, 0);
            loading.textContent = "✅ Image loaded. Click 'Detect & Redact' to process.";
        };
        uploadedImage.src = ev.target.result;
    };
    reader.readAsDataURL(file);
});

detectBtn.addEventListener("click", async () => {
    if (!uploadedImage) {
        alert("Please upload an image first!");
        return;
    }

    if (!tesseractLoaded) {
        alert("OCR engine is still loading. Please wait a moment and try again.");
        return;
    }

    loading.textContent = "⏳ Detecting sensitive information...";
    detectBtn.disabled = true;

    try {
        // Use Tesseract.js for OCR with timeout
        const result = await Promise.race([
            window.ocrWorker.recognize(preview.src),
            new Promise((_, reject) => 
                setTimeout(() => reject(new Error('OCR timeout')), 30000)
            )
        ]);

        const { data: { words } } = result;
        
        // Detect sensitive information and group nearby text into larger regions
        const sensitiveRegions = detectAndGroupSensitiveInformation(words);
        
        // Draw original image
        ctx.drawImage(uploadedImage, 0, 0);
        
        // Apply heavy blur/pixelation to detected regions (no labels)
        sensitiveRegions.forEach(region => {
            applyHeavyRedaction(ctx, region.x, region.y, region.width, region.height);
        });

        outputImage.src = canvas.toDataURL();
        outputImage.style.display = 'block';

        if (sensitiveRegions.length > 0) {
            loading.textContent = `✅ Completely blurred ${sensitiveRegions.length} sensitive area(s)!`;
            console.log("Blurred areas:", sensitiveRegions);
        } else {
            loading.textContent = "ℹ️ No sensitive information detected.";
        }

    } catch (error) {
        console.error("Processing Error:", error);
        if (error.message === 'OCR timeout') {
            loading.textContent = "❌ Processing took too long. Try a smaller image.";
        } else {
            loading.textContent = "❌ Error processing image. Please try again.";
        }
        
        // Fallback: show original image
        outputImage.src = preview.src;
        outputImage.style.display = 'block';
    } finally {
        detectBtn.disabled = false;
    }
});

function detectAndGroupSensitiveInformation(words) {
    const sensitiveRegions = [];
    
    if (!words || words.length === 0) return sensitiveRegions;

    // Patterns for sensitive information
    const patterns = {
        licensePlate: /^[A-Z0-9\s-]{2,12}$/i,
        phone: /^[\+]?[(]?[0-9]{3}[)]?[-\s\.]?[0-9]{3}[-\s\.]?[0-9]{4,6}$/,
        creditCard: /^\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}$/,
        ssn: /^\d{3}[\s-]?\d{2}[\s-]?\d{4}$/,
        email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    };

    const detectedWords = [];

    // First pass: detect individual sensitive words
    words.forEach(word => {
        const cleanText = word.text.replace(/[^a-zA-Z0-9@\.\-\+\s]/g, '').trim();
        
        if (cleanText.length < 2) return;

        for (const [type, pattern] of Object.entries(patterns)) {
            if (pattern.test(cleanText)) {
                const bbox = word.bbox;
                if (bbox && bbox.x0 !== undefined && bbox.y0 !== undefined) {
                    detectedWords.push({
                        x: bbox.x0,
                        y: bbox.y0,
                        width: bbox.x1 - bbox.x0,
                        height: bbox.y1 - bbox.y0,
                        type: type,
                        text: word.text
                    });
                }
                break;
            }
        }
    });

    // Group nearby words into larger regions (especially for license plates)
    const groupedRegions = groupNearbyWords(detectedWords);
    
    return groupedRegions;
}

function groupNearbyWords(detectedWords) {
    const groups = [];
    const used = new Set();
    
    // Sort by x coordinate to group horizontally aligned text
    detectedWords.sort((a, b) => a.x - b.x);
    
    for (let i = 0; i < detectedWords.length; i++) {
        if (used.has(i)) continue;
        
        const current = detectedWords[i];
        const group = [current];
        used.add(i);
        
        // Look for nearby words to group together
        for (let j = i + 1; j < detectedWords.length; j++) {
            if (used.has(j)) continue;
            
            const other = detectedWords[j];
            
            // Check if words are close enough to be part of the same region
            const horizontalDistance = Math.abs(other.x - (current.x + current.width));
            const verticalOverlap = Math.abs(other.y - current.y) < Math.max(current.height, other.height) * 0.5;
            
            if (horizontalDistance < 100 && verticalOverlap) {
                group.push(other);
                used.add(j);
            }
        }
        
        // Create a bounding box that contains all words in the group
        if (group.length > 0) {
            let minX = Math.min(...group.map(w => w.x));
            let minY = Math.min(...group.map(w => w.y));
            let maxX = Math.max(...group.map(w => w.x + w.width));
            let maxY = Math.max(...group.map(w => w.y + w.height));
            
            // Add generous padding for complete coverage
            const padding = 25;
            groups.push({
                x: Math.max(0, minX - padding),
                y: Math.max(0, minY - padding),
                width: Math.min(canvas.width - minX, (maxX - minX) + padding * 2),
                height: Math.min(canvas.height - minY, (maxY - minY) + padding * 2),
                type: group[0].type,
                wordCount: group.length
            });
        }
    }
    
    return groups;
}

function applyHeavyRedaction(ctx, x, y, width, height) {
    // Use heavy blur for complete obscurity
    applyHeavyBlur(ctx, x, y, width, height);
    
    // Alternative: Use pixelation instead of blur (uncomment the line below)
    // applyPixelation(ctx, x, y, width, height);
    
    // No red labels or text - just pure blur/pixelation
}

function applyHeavyBlur(ctx, x, y, width, height) {
    // Create temporary canvas for heavy blurring
    const tempCanvas = document.createElement('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    tempCanvas.width = width;
    tempCanvas.height = height;
    
    // Draw the region to temp canvas
    tempCtx.drawImage(canvas, x, y, width, height, 0, 0, width, height);
    
    // Apply multiple blur passes for complete obscurity
    tempCtx.filter = 'blur(25px)';
    tempCtx.drawImage(tempCanvas, 0, 0);
    
    // Draw heavily blurred region back to main canvas
    ctx.drawImage(tempCanvas, 0, 0, width, height, x, y, width, height);
    
    // Add a second blur pass for extra security
    ctx.filter = 'blur(5px)';
    ctx.drawImage(canvas, x, y, width, height, x, y, width, height);
    ctx.filter = 'none';
}

function applyPixelation(ctx, x, y, width, height) {
    const pixelSize = 12; // Larger pixels for more obscurity
    
    // Get image data
    const imageData = ctx.getImageData(x, y, width, height);
    const data = imageData.data;
    
    // Pixelate by averaging blocks of pixels
    for (let py = 0; py < height; py += pixelSize) {
        for (let px = 0; px < width; px += pixelSize) {
            // Get the average color in the pixel block
            let r = 0, g = 0, b = 0, count = 0;
            
            for (let dy = 0; dy < pixelSize && py + dy < height; dy++) {
                for (let dx = 0; dx < pixelSize && px + dx < width; dx++) {
                    const idx = ((py + dy) * width + (px + dx)) * 4;
                    r += data[idx];
                    g += data[idx + 1];
                    b += data[idx + 2];
                    count++;
                }
            }
            
            r = Math.floor(r / count);
            g = Math.floor(g / count);
            b = Math.floor(b / count);
            
            // Fill the pixel block with the average color
            for (let dy = 0; dy < pixelSize && py + dy < height; dy++) {
                for (let dx = 0; dx < pixelSize && px + dx < width; dx++) {
                    const idx = ((py + dy) * width + (px + dx)) * 4;
                    data[idx] = r;
                    data[idx + 1] = g;
                    data[idx + 2] = b;
                }
            }
        }
    }
    
    // Put the pixelated image data back
    ctx.putImageData(imageData, x, y);
}

function applyBlackBox(ctx, x, y, width, height) {
    // Alternative: Solid black box (most secure)
    ctx.fillStyle = 'black';
    ctx.fillRect(x, y, width, height);
}

downloadBtn.addEventListener("click", () => {
    if (!outputImage.src || outputImage.src === preview.src) {
        alert("Please process an image first!");
        return;
    }
    
    const link = document.createElement("a");
    link.download = "redacted_image.png";
    link.href = canvas.toDataURL();
    link.click();
});

// Clean up worker when page unloads
window.addEventListener('beforeunload', () => {
    if (window.ocrWorker) {
        window.ocrWorker.terminate();
    }
});