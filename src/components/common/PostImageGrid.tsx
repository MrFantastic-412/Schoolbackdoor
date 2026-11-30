import React, { memo, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { getThumbnailUrl, resolveMediaUrl } from '../../utils/mediaUrl';

interface PostImageGridProps {
  images: string[];
  onImageClick: (index: number) => void;
  className?: string;
}

const GridImage: React.FC<{
  rawUrl: string;
  alt: string;
  className?: string;
}> = ({ rawUrl, alt, className = '' }) => {
  const [src, setSrc] = useState(() => getThumbnailUrl(rawUrl));
  const [triedFull, setTriedFull] = useState(false);
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return (
      <div className="w-full h-full min-h-36 flex flex-col items-center justify-center gap-1.5 text-[#635B52] dark:text-[#A89F95] bg-[#E8DDCC]/55 dark:bg-[#23211C]/80 px-3 text-center">
        <ImageOff className="w-5 h-5 opacity-70" />
        <span className="text-[11px] font-medium">Image unavailable</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      referrerPolicy="no-referrer"
      onError={() => {
        const fullUrl = resolveMediaUrl(rawUrl);
        if (!triedFull && fullUrl && src !== fullUrl) {
          setTriedFull(true);
          setSrc(fullUrl);
        } else {
          setFailed(true);
        }
      }}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
    />
  );
};

export const PostImageGrid: React.FC<PostImageGridProps> = memo(({
  images,
  onImageClick,
  className = '',
}) => {
  if (!images || images.length === 0) return null;

  const count = images.length;

  if (count === 1) {
    return (
      <button
        type="button"
        aria-label="Open post attachment in full view"
        className={`mt-3 block w-full aspect-[4/3] sm:aspect-[16/10] max-h-80 rounded-xl overflow-hidden border border-[#171613]/10 dark:border-[#F5EFE3]/12 cursor-pointer bg-[#E8DDCC]/45 dark:bg-[#23211C]/70 group relative text-left ${className}`}
        onClick={() => onImageClick(0)}
      >
        <GridImage
          rawUrl={images[0]}
          alt="Post attachment"
          className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.01]"
        />
      </button>
    );
  }

  if (count === 2) {
    return (
      <div className={`mt-3 grid grid-cols-2 gap-2 rounded-xl overflow-hidden ${className}`}>
        {images.map((img, idx) => (
          <button
            key={idx}
            type="button"
            aria-label={`Open attachment ${idx + 1} of ${count} in full view`}
            className="h-44 sm:h-52 w-full rounded-lg overflow-hidden border border-[#171613]/10 dark:border-[#F5EFE3]/12 cursor-pointer bg-[#E8DDCC]/45 dark:bg-[#23211C]/70 group relative text-left"
            onClick={() => onImageClick(idx)}
          >
            <GridImage
              rawUrl={img}
              alt={`Attachment ${idx + 1}`}
              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          </button>
        ))}
      </div>
    );
  }

  if (count === 3) {
    return (
      <div className={`mt-3 grid grid-cols-2 gap-2 rounded-xl overflow-hidden h-56 sm:h-64 ${className}`}>
        <button
          type="button"
          aria-label="Open attachment 1 of 3 in full view"
          className="h-full w-full rounded-lg overflow-hidden border border-[#171613]/10 dark:border-[#F5EFE3]/12 cursor-pointer bg-[#E8DDCC]/45 dark:bg-[#23211C]/70 group relative text-left"
          onClick={() => onImageClick(0)}
        >
          <GridImage
            rawUrl={images[0]}
            alt="Attachment 1"
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        </button>
        <div className="grid grid-rows-2 gap-2 h-full">
          {images.slice(1, 3).map((img, idx) => (
            <button
              key={idx + 1}
              type="button"
              aria-label={`Open attachment ${idx + 2} of 3 in full view`}
              className="h-full w-full rounded-lg overflow-hidden border border-[#171613]/10 dark:border-[#F5EFE3]/12 cursor-pointer bg-[#E8DDCC]/45 dark:bg-[#23211C]/70 group relative text-left"
              onClick={() => onImageClick(idx + 1)}
            >
              <GridImage
                rawUrl={img}
                alt={`Attachment ${idx + 2}`}
                className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              />
            </button>
          ))}
        </div>
      </div>
    );
  }

  // 4 images (2x2 grid)
  return (
    <div className={`mt-3 grid grid-cols-2 gap-2 rounded-xl overflow-hidden ${className}`}>
      {images.slice(0, 4).map((img, idx) => (
        <button
          key={idx}
          type="button"
          aria-label={`Open attachment ${idx + 1} of 4 in full view`}
          className="h-36 sm:h-44 w-full rounded-lg overflow-hidden border border-[#171613]/10 dark:border-[#F5EFE3]/12 cursor-pointer bg-[#E8DDCC]/45 dark:bg-[#23211C]/70 group relative text-left"
          onClick={() => onImageClick(idx)}
        >
          <GridImage
            rawUrl={img}
            alt={`Attachment ${idx + 1}`}
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        </button>
      ))}
    </div>
  );
});

PostImageGrid.displayName = 'PostImageGrid';
