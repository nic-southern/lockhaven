package screen

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"io"
)

var errData = errors.New("the device sent a damaged picture")

const (
	zrleTile = 64
	// maxPacked bounds one compressed piece. Real ones are far smaller.
	maxPacked = 64 << 20
)

// scratch returns a reusable buffer of RGBA pixels, not cleared.
func (s *Screen) scratch(pixels int) []byte {
	if cap(s.spare) < pixels*4 {
		s.spare = make([]byte, pixels*4)
	}
	return s.spare[:pixels*4]
}

func (s *Screen) line(n int) []byte {
	if cap(s.row) < n {
		s.row = make([]byte, n)
	}
	return s.row[:n]
}

// draw puts RGBA pixels on the screen.
func (s *Screen) draw(area rect, pixels []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for y := range area.h {
		to := ((area.y+y)*s.width + area.x) * 4
		copy(s.pixels[to:to+area.w*4], pixels[y*area.w*4:])
	}
}

func (s *Screen) raw(area rect) error {
	pixels := s.scratch(area.w * area.h)
	if _, err := io.ReadFull(s.in, pixels); err != nil {
		return err
	}
	for i := 3; i < len(pixels); i += 4 {
		pixels[i] = 255
	}
	s.draw(area, pixels)
	return nil
}

func (s *Screen) copyRect(area rect) error {
	head, err := s.full(4)
	if err != nil {
		return err
	}
	fromX, fromY := int(binary.BigEndian.Uint16(head)), int(binary.BigEndian.Uint16(head[2:]))
	if fromX+area.w > s.width || fromY+area.h > s.height {
		return errData
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range area.h {
		y := i
		if fromY < area.y {
			y = area.h - 1 - i // Moving down, so start from the bottom.
		}
		from, to := ((fromY+y)*s.width+fromX)*4, ((area.y+y)*s.width+area.x)*4
		copy(s.pixels[to:to+area.w*4], s.pixels[from:from+area.w*4])
	}
	return nil
}

func set(pixels []byte, at int, c [3]byte) {
	p := pixels[at*4 : at*4+4]
	p[0], p[1], p[2], p[3] = c[0], c[1], c[2], 255
}

func readColor(in io.Reader) (c [3]byte, err error) {
	_, err = io.ReadFull(in, c[:])
	return c, err
}

func readByte(in io.Reader) (byte, error) {
	var b [1]byte
	_, err := io.ReadFull(in, b[:])
	return b[0], err
}

func (s *Screen) zrleRect(area rect) error {
	size, err := s.u32()
	if err != nil {
		return err
	}
	if size > maxPacked {
		return errData
	}
	in, err := s.zrle.next(s.in, int(size))
	if err != nil {
		return err
	}
	for ty := 0; ty < area.h; ty += zrleTile {
		for tx := 0; tx < area.w; tx += zrleTile {
			tile := rect{area.x + tx, area.y + ty, min(zrleTile, area.w-tx), min(zrleTile, area.h-ty)}
			pixels := s.scratch(tile.w * tile.h)
			if err := s.zrleTile(in, tile, pixels); err != nil {
				return err
			}
			s.draw(tile, pixels)
		}
	}
	return s.zrle.finish(s.in)
}

func (s *Screen) zrleTile(in io.Reader, tile rect, pixels []byte) error {
	kind, err := readByte(in)
	if err != nil {
		return err
	}
	total := tile.w * tile.h
	colors := int(kind & 127)
	var palette [127][3]byte
	for i := range colors {
		if palette[min(i, 126)], err = readColor(in); err != nil {
			return err
		}
	}
	switch {
	case kind == 0:
		data := s.line(total * 3)
		if _, err := io.ReadFull(in, data); err != nil {
			return err
		}
		for i := range total {
			set(pixels, i, [3]byte(data[i*3:]))
		}
	case kind == 1:
		for i := range total {
			set(pixels, i, palette[0])
		}
	case kind <= 16:
		bits := 4
		if colors == 2 {
			bits = 1
		} else if colors <= 4 {
			bits = 2
		}
		stride := (tile.w*bits + 7) / 8
		data := s.line(stride * tile.h)
		if _, err := io.ReadFull(in, data); err != nil {
			return err
		}
		for y := range tile.h {
			for x := range tile.w {
				shift := 8 - bits - x*bits%8
				index := int(data[y*stride+x*bits/8]>>shift) & (1<<bits - 1)
				set(pixels, y*tile.w+x, palette[index])
			}
		}
	case kind == 128 || kind >= 130:
		for at := 0; at < total; {
			var c [3]byte
			repeated := true
			if kind == 128 {
				c, err = readColor(in)
			} else {
				var index byte
				index, err = readByte(in)
				repeated = index&128 != 0
				if int(index&127) >= colors {
					return errData
				}
				c = palette[index&127]
			}
			if err != nil {
				return err
			}
			run := 1
			for more := byte(255); repeated && more == 255; {
				if more, err = readByte(in); err != nil {
					return err
				}
				if run += int(more); run > total-at {
					return errData
				}
			}
			for range run {
				set(pixels, at, c)
				at++
			}
		}
	default:
		return errData
	}
	return nil
}

func (s *Screen) compactLength() (int, error) {
	length := 0
	for i := range 3 {
		b, err := s.in.ReadByte()
		if err != nil {
			return 0, err
		}
		if i == 2 {
			return length | int(b)<<14, nil
		}
		length |= int(b&127) << (7 * i)
		if b&128 == 0 {
			break
		}
	}
	return length, nil
}

func (s *Screen) tightRect(area rect) error {
	control, err := s.in.ReadByte()
	if err != nil {
		return err
	}
	for i := range s.tight {
		if control>>i&1 == 1 {
			s.tight[i] = inflater{}
		}
	}
	switch control >> 4 {
	case 8:
		c, err := readColor(s.in)
		if err != nil {
			return err
		}
		pixels := s.scratch(area.w * area.h)
		for i := range area.w * area.h {
			set(pixels, i, c)
		}
		s.draw(area, pixels)
		return nil
	case 9:
		return s.tightJPEG(area)
	}
	if control>>4 > 7 {
		return errData
	}
	return s.tightBasic(area, &s.tight[control>>4&3], control&0x40 != 0)
}

func (s *Screen) tightBasic(area rect, stream *inflater, filtered bool) error {
	var filter byte
	var err error
	if filtered {
		if filter, err = s.in.ReadByte(); err != nil {
			return err
		}
	}
	var palette [256][3]byte
	colors := 0
	stride := area.w * 3
	if filter == 1 {
		last, err := s.in.ReadByte()
		if err != nil {
			return err
		}
		colors = int(last) + 1
		for i := range colors {
			if palette[i], err = readColor(s.in); err != nil {
				return err
			}
		}
		stride = area.w
		if colors <= 2 {
			stride = (area.w + 7) / 8
		}
	} else if filter > 2 {
		return errData
	}

	data := s.line(stride * area.h)
	if len(data) < 12 {
		_, err = io.ReadFull(s.in, data)
	} else {
		var size int
		if size, err = s.compactLength(); err != nil {
			return err
		}
		var in io.Reader
		if in, err = stream.next(s.in, size); err != nil {
			return err
		}
		if _, err = io.ReadFull(in, data); err == nil {
			err = stream.finish(s.in)
		}
	}
	if err != nil {
		return err
	}

	pixels := s.scratch(area.w * area.h)
	switch {
	case filter == 1 && colors <= 2:
		for y := range area.h {
			for x := range area.w {
				set(pixels, y*area.w+x, palette[data[y*stride+x/8]>>(7-x%8)&1])
			}
		}
	case filter == 1:
		for i, index := range data {
			set(pixels, i, palette[index])
		}
	default:
		if filter == 2 {
			undoGradient(data, stride)
		}
		for i := range area.w * area.h {
			set(pixels, i, [3]byte(data[i*3:]))
		}
	}
	s.draw(area, pixels)
	return nil
}

// undoGradient adds back the color guessed from the neighbors above and left.
func undoGradient(data []byte, stride int) {
	for at := range data {
		var left, above, corner int
		if at%stride >= 3 {
			left = int(data[at-3])
		}
		if at >= stride {
			above = int(data[at-stride])
			if at%stride >= 3 {
				corner = int(data[at-stride-3])
			}
		}
		data[at] += byte(min(max(left+above-corner, 0), 255))
	}
}

func (s *Screen) tightJPEG(area rect) error {
	size, err := s.compactLength()
	if err != nil {
		return err
	}
	data := s.line(size)
	if _, err := io.ReadFull(s.in, data); err != nil {
		return err
	}
	// Check the size first, so a small file can't unpack into a huge one.
	head, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || head.Width != area.w || head.Height != area.h {
		return errData
	}
	picture, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return errData
	}
	pixels := s.scratch(area.w * area.h)
	switch picture := picture.(type) {
	case *image.YCbCr:
		for y := range area.h {
			for x := range area.w {
				l, c := picture.YOffset(x, y), picture.COffset(x, y)
				r, g, b := color.YCbCrToRGB(picture.Y[l], picture.Cb[c], picture.Cr[c])
				set(pixels, y*area.w+x, [3]byte{r, g, b})
			}
		}
	default:
		for y := range area.h {
			for x := range area.w {
				r, g, b, _ := picture.At(x, y).RGBA()
				set(pixels, y*area.w+x, [3]byte{byte(r >> 8), byte(g >> 8), byte(b >> 8)})
			}
		}
	}
	s.draw(area, pixels)
	return nil
}
